import { execFile } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { promisify } from 'node:util';
import { gzipSync } from 'node:zlib';

import type { Metafile } from 'esbuild';
import { describe, expect, it } from 'vitest';

// @ts-expect-error The generator is a plain build script without type declarations.
import { generatedPath, renderConsoleModule } from '../../scripts/console-assets.mjs';
import { createStandaloneHost, DomainError } from '@robota-sdk/agent-platform';
import {
  PlatformApiError,
  PlatformClient,
  verifyWebhookSignature,
  ERROR_CODES,
  RUN_ERROR_CODES,
  type ICapabilityView,
} from '@robota-sdk/agent-platform/client';
import { CONSOLE_FILES } from '../console/assets.generated.js';
import {
  LANGUAGES,
  fill,
  firstCommand,
  guideOf,
  landingOf,
  memberLimitsOf,
  offerItemsOf,
  showcasesOf,
} from '../console/description.js';
import { REQUEST_ERRORS, RUN_ERRORS, duration, isDeadLink, untilReset } from '../console/format.js';
import { tokenize } from '../console/highlight.js';
import { insist } from '../console/insist.js';
import {
  WEBHOOK_CHECK_JAVASCRIPT,
  WEBHOOK_CHECK_PYTHON,
  usageBody,
  webhookBody,
} from '../console/samples.js';
import { consoleAssets } from '../index.js';
import { capturingMailer, startHarness } from '../../../agent-platform/src/__tests__/helpers.js';
import { TEXT_ECHO, textEchoBinding } from '../../../agent-platform/src/__tests__/toy.js';

const exec = promisify(execFile);
const pageOf = async (options: Parameters<typeof consoleAssets>[0]): Promise<string> =>
  (await (await consoleAssets(options)('/'))?.text()) ?? '';
const meta = (name: string, content: string) =>
  `<meta name="platform-${name}" content="${content}" />`;

describe('embedded console', () => {
  it('matches a fresh build of the console sources (run `pnpm run console` after editing them)', async () => {
    const { source, inputs } = await (
      renderConsoleModule as () => Promise<{
        source: string;
        inputs: Metafile['inputs'];
      }>
    )();
    // Check the real browser entry point, including imports a bundler might later discard.
    const dependencies = Object.entries(inputs)
      .filter(([file]) => file.startsWith('src/console/'))
      .flatMap(([, file]) => file.imports)
      .filter((edge) => !edge.path.startsWith('src/console/'))
      .map((edge) => edge.original);
    expect(new Set(dependencies)).toEqual(new Set(['@robota-sdk/agent-platform/client']));
    expect(readFileSync(generatedPath as string, 'utf8').replace(/\r\n/g, '\n')).toBe(source);
  });

  it('stays small, and keeps to what its content policy allows', () => {
    const script = CONSOLE_FILES['/console/app.js']?.body ?? '';
    expect(gzipSync(script).length).toBeLessThan(60 * 1024);
    expect(script).not.toContain('innerHTML');
    const page = CONSOLE_FILES['/']?.body ?? '';
    expect(page).not.toMatch(/<style|\sstyle=|\son\w+=|<script(?! src=)/);
  });

  it('ships the design theme with the page without fetching styles or fonts at runtime', () => {
    expect(CONSOLE_FILES['/']?.body).toContain('data-astryx-theme="neutral"');
    expect(CONSOLE_FILES['/']?.body).toContain('data-pd-palette="blue"');
    const css = CONSOLE_FILES['/console/style.css']?.body ?? '';
    expect(css).toContain('--color-text-primary:');
    expect(css).toContain('--radius-element:');
    expect(css).toContain('--pd-accent:');
    expect(css).not.toMatch(/@import|url\(|@font-face/i);
  });

  it('carries the deployment title and API address into the page, escaped', async () => {
    const page = await pageOf({ title: 'Acme <Platform>', apiUrl: 'https://api.example.com' });
    expect(page).toContain('<title>Acme &#60;Platform&#62;</title>');
    expect(page).toContain(meta('api-url', 'https://api.example.com'));
    // `$&` would repeat the match if the title were a replacement pattern.
    expect(await pageOf({ title: 'A$&B' })).toContain('<title>A$&#38;B</title>');
  });

  it('carries the deployment links into the page, escaped, and leaves out what is not given', async () => {
    const page = await pageOf({
      links: {
        terms: 'https://example.com/terms?a=1&b="2"',
      },
    });
    expect(page).toContain(meta('terms-url', 'https://example.com/terms?a=1&#38;b=&#34;2&#34;'));
    expect(page).toContain(meta('privacy-url', ''));
  });

  it('carries what was built on the deployment into the page, and refuses an address that is not https', async () => {
    const showcases = [
      { title: 'Desk <1>', text: 'Say "hi"', url: 'https://desk.example.com/' },
      { title: 'Second', text: 'Another.', url: 'https://second.example.com/' },
    ];
    const page = await pageOf({ links: { showcases } });
    const written = /platform-showcases" content="([^"]*)"/.exec(page)?.[1] ?? '';
    expect(written).not.toMatch(/[<>]/);
    const read = written.replace(/&#(\d+);/g, (_, code: string) =>
      String.fromCharCode(Number(code)),
    );
    expect(showcasesOf(read)).toEqual(showcases);
    expect(await pageOf({})).toContain(meta('showcases', ''));
    for (const nothing of ['', '[{"title":"only"},7]', 'not written by a host'])
      expect(showcasesOf(nothing)).toEqual([]);
    const insecure = [{ title: 'Third', text: 'Plain.', url: 'http://third.example.com/' }];
    await expect(async () => pageOf({ links: { showcases: insecure } })).rejects.toThrow(
      /showcase.*https/,
    );
  });

  it('makes an offer only in the words of the deployment', async () => {
    const offer = { title: 'Free <now>', text: 'First "part".\n\nSecond part.' };
    const page = await pageOf({ links: { offer } });
    expect(page).toContain(meta('offer-title', 'Free &#60;now&#62;'));
    expect(page).toContain(meta('offer-text', 'First &#34;part&#34;.\n\nSecond part.'));
    expect(await pageOf({})).toContain(meta('offer-title', ''));
    expect(page).toContain(meta('offer-items', ''));
    const items = [
      { label: 'Runs "a" day', value: '50', note: 'All <together>.' },
      { label: 'Days', value: '30' },
    ];
    const stated = await pageOf({ links: { offer: { ...offer, items } } });
    const written = /platform-offer-items" content="([^"]*)"/.exec(stated)?.[1] ?? '';
    expect(written).not.toMatch(/[<>]/);
    const read = written.replace(/&#(\d+);/g, (_, code: string) =>
      String.fromCharCode(Number(code)),
    );
    expect(offerItemsOf(read)).toEqual(items);
    expect(offerItemsOf('')).toEqual([]);
    expect(offerItemsOf('[{"label":"only"},7]')).toEqual([]);
    expect(offerItemsOf('not written by a host')).toEqual([]);
    // The kit promises nothing about price or capacity on its own.
    const script = CONSOLE_FILES['/console/app.js']?.body ?? '';
    expect(script).not.toMatch(/\bbeta\b|nothing to pay|free capacity|no card/i);
  });

  it('refuses a link that is not https when the host is assembled', async () => {
    const host = (contact: string) =>
      createStandaloneHost({
        capabilities: [textEchoBinding()],
        operatorTokens: ['operator-token-for-tests'],
        assets: consoleAssets({ links: { contact } }),
      });
    for (const contact of [
      'http://example.com',
      'javascript:alert(1)',
      'example.com',
      'mailto:a@example.com',
      'a@example.com?bcc=b@example.com',
    ])
      expect(() => host(contact)).toThrow(/"contact" must be an https address/);
    expect(() => host('https://example.com/contact')).not.toThrow();
    // A contact may be an address to write to; no other link may.
    expect(await pageOf({ links: { contact: 'help@example.com' } })).toContain(
      meta('contact-url', 'mailto:help@example.com'),
    );
    expect(() => consoleAssets({ links: { terms: 'help@example.com' } })).toThrow(/"terms"/);
  });

  it('passes the links of a composition to the page it serves', async () => {
    const host = createStandaloneHost({
      capabilities: [textEchoBinding()],
      operatorTokens: ['operator-token-for-tests'],
      assets: consoleAssets({ links: { privacy: 'https://example.com/privacy' } }),
    });
    const page = await (await host.fetch(new Request('http://console.test/'))).text();
    expect(page).toContain(meta('privacy-url', 'https://example.com/privacy'));
  });
});

describe('what the console says about the contract', () => {
  it('names every refusal a caller can meet, with the status the gateway answers', async () => {
    expect(Object.keys(REQUEST_ERRORS).sort()).toEqual(
      ERROR_CODES.filter((code) => code !== 'unsupported_command').sort(),
    );
    const host = createStandaloneHost({
      capabilities: [textEchoBinding()],
      operatorTokens: ['operator-token-for-tests'],
      assets: async (path) => {
        throw new DomainError(path.slice(1) as keyof typeof REQUEST_ERRORS, 'test refusal');
      },
    });
    for (const [code, [status]] of Object.entries(REQUEST_ERRORS)) {
      const response = await host.fetch(new Request(`http://console.test/${code}`));
      expect(response.status, code).toBe(status);
      expect(await response.json()).toMatchObject({ error: { code } });
    }
    expect(Object.keys(RUN_ERRORS).sort()).toEqual([...RUN_ERROR_CODES].sort());
  });

  it('tells a dead link from a refused password, as the server words them', async () => {
    const harness = await startHarness({
      accountMail: { ...capturingMailer(), publicUrl: 'https://console.example' },
    });
    try {
      const client = new PlatformClient({ baseUrl: harness.baseUrl });
      const refusal = await client.resetPassword('a.1.1.x', 'a good password').catch((e) => e);
      expect(isDeadLink(refusal)).toBe(true);
      const admin = await harness.client.createAccount('a@example.com', 'short').catch((e) => e);
      expect(admin).toMatchObject({ code: 'invalid_request' });
      expect(isDeadLink(admin)).toBe(false);
    } finally {
      await harness.close();
    }
  });

  it('shows a webhook body in the shape of a real one', async () => {
    const harness = await startHarness();
    try {
      const project = await harness.client.createProject('samples');
      await harness.client.runInProject(project.id, 'run-0001', {
        capability: TEXT_ECHO,
        request: { text: 'hello' },
      });
      const { events } = await harness.client.events();
      const shown = JSON.parse(webhookBody(TEXT_ECHO)) as { events: object[] };
      const finished = events.find((event) => event.type === 'run.finished');
      expect(Object.keys(shown.events[0]!).sort()).toEqual(Object.keys(finished!).sort());
    } finally {
      await harness.close();
    }
  });
});

describe('the webhook check the guide shows', () => {
  const secret = 'whsec_for-tests';
  const body = JSON.stringify({ projectId: 'p_1', note: 'caf\u00e9' });
  /** Signed as the platform signs, with one thing wrong in each case but the first. */
  const cases = (): [string, string | undefined, string][] => {
    const now = Math.floor(Date.now() / 1000);
    const signed = (t: number, key = secret) =>
      `t=${t},v1=${createHmac('sha256', key).update(`${t}.${body}`).digest('base64url')}`;
    return [
      ['good', signed(now), body],
      ['another body', signed(now), `${body} `],
      ['another secret', signed(now, 'whsec_other'), body],
      ['old', signed(now - 400), body],
      ['cut short', signed(now).slice(0, -1), body],
      ['garbage', 'v1=x', body],
      ['missing', undefined, body],
    ];
  };

  it('agrees with the verifier the kit ships, in JavaScript', async () => {
    const source = `data:text/javascript,${encodeURIComponent(WEBHOOK_CHECK_JAVASCRIPT)}`;
    const { isFromPlatform } = (await import(/* @vite-ignore */ source)) as {
      isFromPlatform: (
        secret: string,
        header: string | undefined,
        body: string,
      ) => Promise<boolean>;
    };
    for (const [name, header, text] of cases()) {
      const expected = await verifyWebhookSignature(secret, header, text);
      expect(expected, name).toBe(name === 'good');
      expect(await isFromPlatform(secret, header, text), name).toBe(expected);
    }
  });

  // Without Python the test fails: this program is what we show.
  it('agrees with it in Python', async () => {
    const python = process.platform === 'win32' ? 'python' : 'python3';
    const all = cases();
    const program = `${WEBHOOK_CHECK_PYTHON}
import json, sys
print(json.dumps([is_from_platform(sys.argv[1], h, b.encode()) for _, h, b in json.loads(sys.argv[2])]))`;
    const input = JSON.stringify(all.map(([name, header, text]) => [name, header ?? null, text]));
    // -I and the bare environment keep the machine's own Python settings out.
    const { stdout } = await exec(python, ['-I', '-c', program, secret, input], {
      env: { PATH: process.env.PATH },
    });
    expect(JSON.parse(stdout)).toEqual(all.map(([name]) => name === 'good'));
  });
});

describe('a request that got no answer', () => {
  const failure = (code: 'network' | 'internal' | 'quota_exceeded') =>
    new PlatformApiError(code, 0, code);
  /** Fails with each of these in turn, then answers. */
  const failing = (...errors: PlatformApiError[]) => {
    const calls = { count: 0 };
    const send = async () => {
      calls.count += 1;
      const error = errors.shift();
      if (error) throw error;
      return 'answer';
    };
    return { calls, send };
  };
  const watched = () => {
    const pauses: number[] = [];
    let lost = 0;
    return {
      pauses,
      lostCount: () => lost,
      options: {
        lost: () => void (lost += 1),
        going: () => true,
        wait: async (ms: number) => void pauses.push(ms),
      },
    };
  };

  it('is sent again after growing pauses, until it is answered', async () => {
    const { send } = failing(...Array.from({ length: 6 }, () => failure('network')));
    const { options, pauses, lostCount } = watched();
    expect(await insist(send, options)).toBe('answer');
    expect(pauses).toEqual([1_000, 2_000, 4_000, 8_000, 15_000, 15_000]);
    expect(lostCount()).toBe(6);
  });

  it('is not confused with a refusal, which ends it at once', async () => {
    const { send, calls } = failing(failure('quota_exceeded'));
    const { options, lostCount } = watched();
    await expect(insist(send, options)).rejects.toMatchObject({ code: 'quota_exceeded' });
    expect([calls.count, lostCount()]).toEqual([1, 0]);
  });

  it('is given up after its tries, or once nobody looks', async () => {
    const twice = failing(failure('internal'), failure('network'), failure('network'));
    const { options } = watched();
    await expect(insist(twice.send, { ...options, tries: 2 })).rejects.toMatchObject({
      code: 'network',
    });
    expect(twice.calls.count).toBe(2);
    const left = failing(failure('network'));
    expect(await insist(left.send, { ...options, going: () => false })).toBeUndefined();
    expect(left.calls.count).toBe(1);
  });
});

describe('what a capability describes', () => {
  const view = (detail: Record<string, unknown>): ICapabilityView => ({
    id: TEXT_ECHO,
    unit: 'character',
    available: true,
    detail,
  });

  it('is read when well formed and left out when not', () => {
    const step = { title: 'One', text: 'Do it.', code: [{ language: 'bash', source: 'true' }] };
    expect(guideOf(view({ guide: { title: 'T', intro: 'I', steps: [step] } }))).toEqual({
      title: 'T',
      intro: 'I',
      steps: [step],
    });
    for (const guide of [undefined, 'text', [], { title: 'T' }, { title: 1, intro: 'I' }])
      expect(guideOf(view({ guide })), JSON.stringify(guide)).toBeUndefined();
    const odd = { title: 'T', intro: 'I', steps: [null, { title: 'x' }, { ...step, code: [{}] }] };
    expect(guideOf(view({ guide: odd }))?.steps).toEqual([{ ...step, code: [] }]);
    expect(landingOf(view({ landing: { headline: 'H', lead: 'L' } }))).toEqual({
      headline: 'H',
      lead: 'L',
      exchange: [],
      points: [],
    });
  });

  it('gives a first command: its own, or its example quoted for a shell', async () => {
    const code = [
      { language: 'json', source: '{}' },
      { language: 'bash', source: 'curl {{api}}' },
    ];
    const guide = { title: 'T', intro: 'I', steps: [{ title: 'a', text: 'b', code }] };
    expect(firstCommand(view({ guide }))).toBe('curl {{api}}');
    const command = firstCommand(view({ example: { text: "it's $HOME" } }));
    expect(command).toContain(String.raw`"text": "it'\''s $HOME"`);
    expect(command).toContain(TEXT_ECHO);
  });

  it('puts the address and the key into code as they are', () => {
    expect(fill('{{api}} {{key}} {{api}}', 'https://a.example')).toBe(
      'https://a.example $ROBOTA_API_KEY https://a.example',
    );
    expect(fill('{{key}}', '', 'sk_$&')).toBe('sk_$&');
  });

  it('reads member limits only where a view states both', () => {
    const limits = { maxConcurrentRuns: 1, dailyUnitLimit: 5 };
    expect(memberLimitsOf({}, { memberLimits: limits })).toEqual(limits);
    expect(memberLimitsOf({ memberLimits: { dailyUnitLimit: 5 } }, undefined)).toBeUndefined();
  });
});

describe('small words', () => {
  it('colours code without losing a character', () => {
    const sources = [
      WEBHOOK_CHECK_JAVASCRIPT,
      WEBHOOK_CHECK_PYTHON,
      webhookBody(TEXT_ECHO),
      `RUN="a \\" b" # it's\ncurl -d '{"a": 1}' $RUN <<JSON`,
      `'never closed`,
      '',
    ];
    for (const language of LANGUAGES)
      for (const source of sources)
        expect(
          tokenize(source, language)
            .map((token) => token.text)
            .join(''),
        ).toBe(source);
    expect(tokenize('{"a": "b"}', 'json').filter((token) => token.kind)).toEqual([
      { text: '"a"', kind: 'name' },
      { text: '"b"', kind: 'string' },
    ]);
  });

  it('keeps the samples of the landing page within their panel', () => {
    for (const source of [webhookBody('agent.run@1'), usageBody('agent.run@1')])
      for (const line of source.split('\n')) expect(line.length, line).toBeLessThanOrEqual(58);
  });

  it('says how long', () => {
    expect([40, 1_250, 61_000, 3_720_000].map(duration)).toEqual([
      '40 ms',
      '1.3 s',
      '1 min 1 s',
      '1 h 2 min',
    ]);
    expect(untilReset(new Date('2026-12-31T17:30:00Z'))).toBe('6 h 30 min');
    expect(untilReset(new Date('2026-12-31T23:59:30Z'))).toBe('1 min');
  });
});
