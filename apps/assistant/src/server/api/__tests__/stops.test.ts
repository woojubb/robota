import { readdirSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { readStopToken, stopToken } from '../stop-tokens';
import { visitorLink } from '../visitor-links';
import { SECRET, setting } from './setting';

describe('the link at the end of a mail', () => {
  it('names what it stops, and no other secret or word makes one', async () => {
    const stop = { kind: 'letters', whom: 'a'.repeat(64) } as const;
    const token = await stopToken(SECRET, stop);
    expect(await readStopToken(SECRET, token)).toEqual(stop);
    for (const wrong of [
      token.replace('letters', 'reminders'),
      token.replace('aa', 'ab'),
      `${token}a`,
      await stopToken('t'.repeat(32), stop),
      '',
    ])
      expect(await readStopToken(SECRET, wrong)).toBeUndefined();
  });

  it('holds for as long as the mail it was sent in is kept', async () => {
    // As they were sent on the first day: whatever changes here, these go on working.
    for (const [whom, token] of [
      [
        { kind: 'letters', whom: 'a'.repeat(64) },
        `letters.${'a'.repeat(64)}.zqQBEvw4oIf5Gczc7h__RBAAaiCi6ZIp1RTOFW3Syww`,
      ],
      [
        { kind: 'reminders', whom: 'Qm9iJ3MtaWQtMTIzNA' },
        'reminders.Qm9iJ3MtaWQtMTIzNA.wEvww9XneuuwlIeik5J7emFQq6ER2gdEMFlCsc3CbaE',
      ],
    ] as const) {
      expect(await stopToken('s'.repeat(32), whom)).toBe(token);
      expect(await readStopToken('s'.repeat(32), token)).toEqual(whom);
    }
  });

  it('changes nothing when it is opened, and stops the letters when the button is pressed', async () => {
    const s = setting();
    const path = `/api/stops/${await stopToken(SECRET, { kind: 'letters', whom: 'digest' })}`;
    const reader = s.browser();
    const opened = await reader.ask(`GET ${path}`, { headers: { 'accept-language': 'en-US' } });
    expect(opened.text).toContain('<form method="post"><button>Stop</button></form>');
    expect(opened.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(s.directory.stopped('digest')).toBe(false);
    // As the server of a mail company does it.
    const pressed = await reader.ask(`POST ${path}`, {
      raw: 'List-Unsubscribe=One-Click',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'sec-fetch-site': 'cross-site',
      },
    });
    expect(pressed.status).toBe(200);
    expect(s.directory.stopped('digest')).toBe(true);
  });

  it('stops the reminders of the person it was made for, not of whoever is signed in', async () => {
    const s = setting();
    const [a, b] = [s.browser(), s.browser()];
    await a.signIn('a@example.org');
    await b.signIn('b@example.org');
    const [first = ''] = [...s.objects.keys()];
    await b.ask(`POST /api/stops/${await stopToken(SECRET, { kind: 'reminders', whom: first })}`);
    const told: string[] = [];
    await s.directory.work({
      person: (id) => ({
        request: ({ body }) => {
          told.push(`${id} ${JSON.stringify(body)}`);
          return Promise.resolve({ status: 200, body: {} });
        },
        sessionEnded: () => Promise.resolve(),
        erase: () => Promise.resolve(true),
      }),
      platform: { deleteEndUserRuns: () => Promise.reject(new Error('not asked')) },
    });
    expect(told).toEqual([`${first} {"mailReminders":false}`]);
  });

  it('says so when it is broken', async () => {
    const answer = await setting()
      .browser()
      .ask('GET /api/stops/letters.x.y', { headers: { 'accept-language': 'en' } });
    expect(answer.status).toBe(404);
    expect(answer.text).toContain('This link does not work');
  });
});

describe('links of the visitor service that lived here', () => {
  const leadsTo = (path: string) =>
    visitorLink(new URL(`https://desk.test${path}`), 'https://visitors.test')?.headers.get(
      'location',
    );

  it('lead to where it lives now, with the same path and query', () => {
    expect(leadsTo('/a/abcdefghjk?embed=1')).toBe('https://visitors.test/a/abcdefghjk?embed=1');
    expect(leadsTo('/embed.js')).toBe('https://visitors.test/embed.js');
    expect(leadsTo('/embed/x?y=%2F')).toBe('https://visitors.test/embed/x?y=%2F');
    expect(leadsTo('/a//evil.test/')).toBe('https://visitors.test/a//evil.test/');
    // An owner's bookmark of one of their agents there.
    expect(leadsTo('/app/agents/a1/messages?lang=ko')).toBe(
      'https://visitors.test/app/agents/a1/messages?lang=ko',
    );
    // The pictures that previews of links already posted ask for.
    for (const picture of ['/og-en.png', '/og-ko.png'])
      expect(leadsTo(picture)).toBe(`https://visitors.test${picture}`);
  });

  it('leave the pages that are here alone', () => {
    for (const path of [
      '/',
      '/app',
      '/app/agenda',
      '/app/agents',
      '/a',
      '/assets/a.js',
      '/embed.json',
      '/api/me',
    ])
      expect(leadsTo(path)).toBeUndefined();
    for (const file of readdirSync(new URL('../../../web/public', import.meta.url)))
      expect(leadsTo(`/${file}`), file).toBeUndefined();
  });
});
