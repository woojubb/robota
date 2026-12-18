/**
 * Records what the library routes answer: the knowledge wiki, search, the menu layout, side chats,
 * settings and the agent's browser. Each scenario writes the status, the body shape and the error message
 * of every call into a golden file, so any change of an answer appears as a diff of that file. A shape hides
 * every value, so the few values that tell two answers apart (a count, a flag, a title, an order) are written
 * down beside it under `~values`.
 *
 * Nothing recorded may depend on the machine: whether a Chromium is installed decides what the harness
 * reports for the agent's browser, so every scenario pins it unless it is the one that varies it.
 */
import { createDefaultProviderDefinitions } from '@robota-sdk/agent-provider/builtin';
import { formatSupportedProviderTypes } from '@robota-sdk/agent-core';
import { afterEach, describe, expect, it } from 'vitest';

import { describeReply, expectGolden, startProbe } from '../../testing/api-probe.js';
import { createFixtureWebRoot, startHarness } from '../../testing/harness.js';

import type { IApiReply, IHarness } from '../../testing/harness.js';

let harness: IHarness | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

async function start(options: Parameters<typeof startHarness>[0] = {}) {
  harness = await startHarness({
    gui: true,
    webRoot: createFixtureWebRoot(),
    // A machine with a Chromium and one without must record the same answers.
    browserAvailable: () => false,
    ...options,
  });
  return startProbe(harness);
}

type TProbe = Awaited<ReturnType<typeof start>>;

function bodyOf(reply: IApiReply): Record<string, any> {
  return reply.body as Record<string, any>;
}

/**
 * Replaces the list of provider types the product names in a refusal, so that adding a provider does not
 * change a recording that is about the refusal. The list is computed the way the product computes it.
 */
function maskProviderList(probe: TProbe, label: string): void {
  const list = formatSupportedProviderTypes(createDefaultProviderDefinitions());
  const recorded = probe.results[label]!;
  expect(recorded.error).toContain(list);
  probe.results[label] = { ...recorded, error: recorded.error!.split(list).join('<providers>') };
}

/** The golden: every probe, then the values worth pinning under a key no probe label can have. */
function recorded(probe: TProbe, values: Record<string, unknown>): Record<string, unknown> {
  return { ...probe.results, '~values': values };
}

/** A setup call whose failure must stop the test instead of being recorded as an error answer. */
async function setup(probe: TProbe, method: string, path: string, body?: unknown) {
  const reply = await probe.client.send(method, path, body);
  expect(reply.status).toBe(200);
  return bodyOf(reply);
}

/** Reads the id of the claim whose text is given, so the next call can name it. */
async function claimIdOf(probe: TProbe, pageId: string, claimText: string): Promise<string> {
  const { page } = await setup(probe, 'GET', `wiki/pages/${pageId}`);
  return (page.claims as { id: string; text: string }[]).find((claim) => claim.text === claimText)!
    .id;
}

describe('the library routes', () => {
  it('lists, files and reads pages and adds claims to them', async () => {
    const probe = await start();
    const values: Record<string, unknown> = {};
    const empty = await probe.call('pages-empty', 'GET', 'wiki/pages');
    values['pages-empty'] = bodyOf(empty).pages;
    const created = await probe.call('page-create', 'POST', 'wiki/pages', {
      title: 'Mina',
      kind: 'person',
      text: 'Mina drinks green tea',
    });
    expect(created.status).toBe(200);
    values['page-create-id'] = bodyOf(created).pageId;
    await probe.call('page-create-kind-unknown', 'POST', 'wiki/pages', {
      title: 'X',
      kind: 'planet',
      text: 'y',
    });
    await probe.call('page-create-title-missing', 'POST', 'wiki/pages', {
      kind: 'person',
      text: 'y',
    });
    await probe.call('page-create-text-blank', 'POST', 'wiki/pages', {
      title: 'Blank',
      kind: 'person',
      text: '   ',
    });
    await probe.call('page-create-body-not-object', 'POST', 'wiki/pages', ['Mina']);
    await probe.call('page-create-secret', 'POST', 'wiki/pages', {
      title: 'Bank',
      kind: 'matter',
      text: 'password: hunter2-very-secret',
    });
    const one = await probe.call('pages-one', 'GET', 'wiki/pages');
    values['pages-one'] = bodyOf(one).pages.map((page: Record<string, unknown>) => [
      page['id'],
      page['kind'],
      page['title'],
      page['currentClaims'],
    ]);
    await probe.call('page-read', 'GET', 'wiki/pages/mina');
    await probe.call('page-read-unknown', 'GET', 'wiki/pages/nobody');

    const added = await probe.call('claim-add', 'POST', 'wiki/pages/mina/claims', {
      text: 'Mina lives in Busan',
    });
    expect(added.status).toBe(200);
    const tea = await claimIdOf(probe, 'mina', 'Mina drinks green tea');
    await probe.call('claim-supersede', 'POST', 'wiki/pages/mina/claims', {
      text: 'Mina drinks barley tea',
      supersedes: tea,
    });
    // The answer names the claim by an id that differs between runs, so the id is masked before it is recorded.
    const again = await probe.client.send('POST', 'wiki/pages/mina/claims', {
      text: 'Mina drinks coffee',
      supersedes: tea,
    });
    probe.results['claim-supersede-again'] = describeReply(again, { mask: [tea] });
    await probe.call('claim-supersede-unknown', 'POST', 'wiki/pages/mina/claims', {
      text: 'Mina drinks milk',
      supersedes: 'no-such-claim',
    });
    await probe.call('claim-add-unknown-page', 'POST', 'wiki/pages/nobody/claims', { text: 'x' });
    await probe.call('claim-add-text-missing', 'POST', 'wiki/pages/mina/claims', {});
    await probe.call('claim-add-secret', 'POST', 'wiki/pages/mina/claims', {
      text: 'password: hunter2-very-secret',
    });
    const after = await probe.call('page-read-after-claims', 'GET', 'wiki/pages/mina');
    values['claims-after'] = bodyOf(after).page.claims.map((claim: Record<string, unknown>) => ({
      text: claim['text'],
      origin: (claim['source'] as Record<string, unknown>)['origin'],
      current: claim['validTo'] === undefined,
      superseded: claim['supersededBy'] !== undefined,
    }));
    await probe.call('page-method-not-allowed', 'DELETE', 'wiki/pages/mina');
    await probe.call('pages-method-not-allowed', 'DELETE', 'wiki/pages');
    await expectGolden(recorded(probe, values), 'library-wiki-pages');
  });

  it('searches the pages and reads the change log and the check', async () => {
    const probe = await start();
    const values: Record<string, unknown> = {};
    for (const [title, kind, text] of [
      ['Mina', 'person', 'Mina lives in Busan'],
      ['Ferry', 'matter', 'The ferry leaves from Busan at nine'],
    ] as const) {
      await setup(probe, 'POST', 'wiki/pages', { title, kind, text });
    }
    const found = async (label: string, path: string) => {
      const reply = await probe.call(label, 'GET', path);
      values[label] = bodyOf(reply).results.map((hit: Record<string, any>) => [
        hit['page'].id,
        hit['matches'],
      ]);
    };
    await found('search-match', 'search?q=busan');
    await found('search-two-words', 'search?q=ferry%20nine');
    await found('search-no-match', 'search?q=nothing-matches-this');
    await found('search-blank', 'search?q=%20%20');
    await found('search-no-query', 'search');
    const log = await probe.call('log', 'GET', 'wiki/log');
    values['log-actions'] = bodyOf(log).entries.map(
      (entry: Record<string, unknown>) => entry['action'],
    );
    const lint = await probe.call('lint', 'GET', 'wiki/lint');
    values['lint'] = bodyOf(lint);
    const logAfter = await probe.call('log-after-lint', 'GET', 'wiki/log');
    values['lint-left-the-log-alone'] =
      bodyOf(logAfter).entries.length === bodyOf(log).entries.length;
    await expectGolden(recorded(probe, values), 'library-wiki-search-log');
  });

  it('forgets a claim, a page, and answers when nothing is removed', async () => {
    const probe = await start();
    const values: Record<string, unknown> = {};
    await setup(probe, 'POST', 'wiki/pages', {
      title: 'Mina',
      kind: 'person',
      text: 'Mina drinks green tea',
    });
    await setup(probe, 'POST', 'wiki/pages/mina/claims', { text: 'Mina lives in Busan' });
    const busan = await claimIdOf(probe, 'mina', 'Mina lives in Busan');

    await probe.call('forget-neither', 'POST', 'wiki/forget', {});
    await probe.call('forget-both', 'POST', 'wiki/forget', { claimId: busan, pageId: 'mina' });
    await probe.call('forget-claim-blank', 'POST', 'wiki/forget', { claimId: ' ' });
    const claim = await probe.call('forget-claim', 'POST', 'wiki/forget', { claimId: busan });
    values['forget-claim'] = {
      removed: bodyOf(claim).removed,
      conversations: bodyOf(claim).conversations,
      staysExplained: bodyOf(claim).stays.length > 3,
    };
    const claimAgain = await probe.call('forget-claim-again', 'POST', 'wiki/forget', {
      claimId: busan,
    });
    const claimUnknown = await probe.call('forget-claim-unknown', 'POST', 'wiki/forget', {
      claimId: 'no-such-claim',
    });
    values['forget-claim-nothing-removed'] = [bodyOf(claimAgain), bodyOf(claimUnknown)];
    const left = await probe.call('page-after-claim-forgotten', 'GET', 'wiki/pages/mina');
    values['claims-left'] = bodyOf(left).page.claims.map(
      (one: Record<string, unknown>) => one['text'],
    );
    const page = await probe.call('forget-page', 'POST', 'wiki/forget', { pageId: 'mina' });
    values['forget-page'] = {
      removed: bodyOf(page).removed,
      conversations: bodyOf(page).conversations,
      staysExplained: bodyOf(page).stays.length > 3,
    };
    const pageAgain = await probe.call('forget-page-again', 'POST', 'wiki/forget', {
      pageId: 'mina',
    });
    const pageUnknown = await probe.call('forget-page-unknown', 'POST', 'wiki/forget', {
      pageId: 'nobody',
    });
    values['forget-page-nothing-removed'] = [bodyOf(pageAgain), bodyOf(pageUnknown)];
    await probe.call('page-after-page-forgotten', 'GET', 'wiki/pages/mina');
    const log = await probe.call('log-after-forget', 'GET', 'wiki/log');
    values['log-after-forget'] = {
      actions: bodyOf(log).entries.map((entry: Record<string, unknown>) => entry['action']),
      namesTheForgottenPage: JSON.stringify(bodyOf(log).entries).includes('mina'),
    };
    await probe.call(
      'forget-without-write-header',
      'POST',
      'wiki/forget',
      { pageId: 'mina' },
      {
        write: false,
      },
    );
    await probe.call(
      'forget-without-cookie',
      'POST',
      'wiki/forget',
      { pageId: 'mina' },
      {
        cookie: false,
      },
    );
    await expectGolden(recorded(probe, values), 'library-wiki-forget');
  });

  it('keeps the menu order and refuses what is not a tab', async () => {
    const probe = await start();
    const values: Record<string, unknown> = {};
    const empty = await probe.call('layout-empty', 'GET', 'layout');
    values['layout-empty'] = bodyOf(empty).tabs;
    const saved = await probe.call('layout-save', 'POST', 'layout', {
      tabs: ['feed', 'chat', 'feed', 'library', 'space:space-ab-1'],
    });
    values['layout-save'] = bodyOf(saved).tabs;
    const read = await probe.call('layout-read', 'GET', 'layout');
    values['layout-read'] = bodyOf(read).tabs;
    await probe.call('layout-save-unknown-tab', 'POST', 'layout', { tabs: ['chat', 'nowhere'] });
    await probe.call('layout-save-not-a-string', 'POST', 'layout', { tabs: ['chat', 3] });
    await probe.call('layout-save-not-a-list', 'POST', 'layout', { tabs: 'chat' });
    await probe.call('layout-save-no-body', 'POST', 'layout');
    await probe.call('layout-save-too-many', 'POST', 'layout', {
      tabs: Array.from({ length: 201 }, () => 'chat'),
    });
    const afterRefusals = await probe.call('layout-read-after-refusals', 'GET', 'layout');
    values['layout-after-refusals'] = bodyOf(afterRefusals).tabs;
    await probe.call('layout-save-empty', 'POST', 'layout', { tabs: [] });
    const afterEmpty = await probe.call('layout-read-after-empty', 'GET', 'layout');
    values['layout-after-empty'] = bodyOf(afterEmpty).tabs;
    await probe.call('layout-method-not-allowed', 'DELETE', 'layout');
    await expectGolden(recorded(probe, values), 'library-layout');
  });

  it('records side chats, lists them newest first and removes them', async () => {
    const probe = await start();
    const values: Record<string, unknown> = {};
    const listed = (reply: IApiReply) =>
      bodyOf(reply).sideChats.map((chat: Record<string, unknown>) => [
        chat['id'],
        chat['parentId'] ?? null,
        chat['title'],
      ]);
    await probe.call('side-chats-empty', 'GET', 'side-chats');
    await probe.call('side-chat-add', 'POST', 'side-chats', {
      id: 'side-one',
      title: 'Packing list',
    });
    await probe.call('side-chat-add-beside', 'POST', 'side-chats', {
      id: 'side-two',
      parentId: 'main-1',
      title: '  How   long is the\nferry? ',
    });
    const again = await probe.call('side-chat-add-again', 'POST', 'side-chats', {
      id: 'side-one',
      parentId: 'main-9',
      title: 'Ignored: already recorded',
    });
    values['side-chat-add-again'] = [
      bodyOf(again).sideChat.title,
      bodyOf(again).sideChat.parentId ?? null,
    ];
    await probe.call('side-chat-add-no-title', 'POST', 'side-chats', { id: 'side-three' });
    await probe.call('side-chat-add-secret-title', 'POST', 'side-chats', {
      id: 'side-four',
      title: 'password: hunter2-very-secret',
    });
    await probe.call('side-chat-add-title-not-text', 'POST', 'side-chats', {
      id: 'side-five',
      title: 7,
    });
    await probe.call('side-chat-add-id-missing', 'POST', 'side-chats', { title: 'x' });
    await probe.call('side-chat-add-id-invalid', 'POST', 'side-chats', {
      id: '../config',
      title: 'x',
    });
    await probe.call('side-chat-add-parent-invalid', 'POST', 'side-chats', {
      id: 'side-six',
      parentId: 'a/b',
      title: 'x',
    });
    await probe.call('side-chat-add-parent-blank', 'POST', 'side-chats', {
      id: 'side-seven',
      parentId: '',
      title: 'x',
    });
    const list = await probe.call('side-chats-list', 'GET', 'side-chats');
    values['side-chats-list'] = listed(list);
    const removed = await probe.call('side-chat-remove', 'POST', 'side-chats/side-one/remove');
    values['side-chat-remove'] = bodyOf(removed);
    await probe.call('side-chat-remove-again', 'POST', 'side-chats/side-one/remove');
    await probe.call('side-chat-remove-unknown', 'POST', 'side-chats/nobody/remove');
    const after = await probe.call('side-chats-list-after-remove', 'GET', 'side-chats');
    values['side-chats-after-remove'] = listed(after);
    await probe.call('side-chat-remove-wrong-method', 'GET', 'side-chats/side-two/remove');
    await expectGolden(recorded(probe, values), 'library-side-chats');
  });

  it('shows the settings of an unmanaged profile and saves a profile', async () => {
    const probe = await start();
    const values: Record<string, unknown> = {};
    const flags = (reply: IApiReply) => {
      const body = bodyOf(reply);
      // The scripted model's address differs between runs, so the profile says only whether it is that one.
      const { baseURL, ...saved } = body['provider'] ?? {};
      return {
        provider: {
          ...saved,
          ...(baseURL !== undefined && {
            baseURL: baseURL === harness!.model.baseURL ? '<scripted model>' : baseURL,
          }),
        },
        activeProvider: body['activeProvider'],
        providerManaged: body['providerManaged'],
        providerRestartRequired: body['providerRestartRequired'],
        browserAvailable: body['browser'].available,
      };
    };
    const first = await probe.call('settings-unmanaged', 'GET', 'settings');
    values['settings-unmanaged'] = {
      ...flags(first),
      typesInclude: ['anthropic', 'openai'].map((type) =>
        bodyOf(first).providerTypes.includes(type),
      ),
      stateDirIsTheState: bodyOf(first).stateDir === harness!.stateDir,
    };
    await probe.call('settings-wrong-method', 'POST', 'settings');
    await probe.call('provider-type-missing', 'PUT', 'settings/provider', { model: 'm' });
    await probe.call('provider-model-missing', 'PUT', 'settings/provider', { type: 'openai' });
    await probe.call('provider-type-unknown', 'PUT', 'settings/provider', {
      type: 'no-such-provider',
      model: 'm',
    });
    maskProviderList(probe, 'provider-type-unknown');
    await probe.call('provider-base-url-invalid', 'PUT', 'settings/provider', {
      type: 'openai',
      model: 'm',
      baseURL: 'not a url',
      apiKeyEnv: 'SCRIPTED_KEY',
    });
    await probe.call('provider-key-name-invalid', 'PUT', 'settings/provider', {
      type: 'openai',
      model: 'm',
      apiKeyEnv: 'not a name',
    });
    await probe.call('provider-key-not-set', 'PUT', 'settings/provider', {
      type: 'openai',
      model: 'm',
      apiKeyEnv: 'KEY_THAT_IS_NOT_SET',
    });
    await probe.call('provider-body-not-object', 'PUT', 'settings/provider', ['openai']);
    const refused = await probe.call('settings-after-refusals', 'GET', 'settings');
    values['settings-after-refusals-unchanged'] =
      JSON.stringify(flags(refused)) === JSON.stringify(flags(first));
    const changed = await probe.call('provider-save-new-model', 'PUT', 'settings/provider', {
      type: 'openai',
      model: 'another-model',
      apiKeyEnv: 'SCRIPTED_KEY',
    });
    values['provider-save-new-model'] = bodyOf(changed);
    const savedSettings = await probe.call('settings-after-save', 'GET', 'settings');
    // A saved profile replaces the whole one: the base URL the run started with is not kept.
    values['settings-after-save'] = flags(savedSettings);
    const same = bodyOf(savedSettings).activeProvider as { type: string; model: string };
    const unchanged = await probe.call('provider-save-same-as-active', 'PUT', 'settings/provider', {
      type: same.type,
      model: same.model,
      apiKeyEnv: 'SCRIPTED_KEY',
    });
    values['provider-save-same-as-active'] = bodyOf(unchanged);
    const withUrl = await probe.call('provider-save-with-base-url', 'PUT', 'settings/provider', {
      type: same.type,
      model: same.model,
      baseURL: harness!.model.baseURL,
      apiKeyEnv: 'SCRIPTED_KEY',
    });
    values['provider-save-with-base-url'] = bodyOf(withUrl);
    const last = await probe.call('settings-after-same', 'GET', 'settings');
    values['settings-after-same'] = flags(last);
    await expectGolden(recorded(probe, values), 'library-settings');
  });

  it('shows the settings of a provider managed by the host and refuses a change', async () => {
    const probe = await start({ providerManaged: true });
    const values: Record<string, unknown> = {};
    const view = (reply: IApiReply) => {
      const { stateDir: _state, ...body } = bodyOf(reply);
      return { ...body, contextWindowNote: String(body['contextWindowNote']).slice(0, 30) };
    };
    const first = await probe.call('settings-managed', 'GET', 'settings');
    values['settings-managed'] = view(first);
    await probe.call('provider-save-refused', 'PUT', 'settings/provider', {
      type: 'openai',
      model: 'another-model',
      apiKeyEnv: 'SCRIPTED_KEY',
    });
    // The refusal comes before the body is read, so an invalid body is refused the same way.
    await probe.call('provider-save-invalid-refused', 'PUT', 'settings/provider', {
      type: 'no-such-provider',
    });
    const after = await probe.call('settings-managed-after', 'GET', 'settings');
    values['settings-managed-after-unchanged'] =
      JSON.stringify(view(after)) === JSON.stringify(view(first));
    await expectGolden(recorded(probe, values), 'library-settings-managed');
  });

  it('shows the settings with a stated context window', async () => {
    const probe = await start({ contextWindow: 262_144 });
    const reply = await probe.call('settings-window-stated', 'GET', 'settings');
    await expectGolden(
      recorded(probe, {
        contextWindow: bodyOf(reply).contextWindow,
        noteGiven: 'contextWindowNote' in bodyOf(reply),
      }),
      'library-settings-window',
    );
  });

  it('answers for a browser that is not there and stops what drives it', async () => {
    const probe = await start({ browserAvailable: () => false });
    const values: Record<string, unknown> = {};
    const before = await probe.call('browser-unavailable', 'GET', 'browser');
    values['browser-unavailable'] = bodyOf(before);
    const shot = await probe.call('browser-screenshot-no-page', 'GET', 'browser/screenshot');
    values['browser-screenshot-no-page'] = bodyOf(shot);
    const stopped = await probe.call('browser-stop', 'POST', 'browser/stop');
    values['browser-stop'] = bodyOf(stopped);
    const after = await probe.call('browser-after-stop', 'GET', 'browser');
    values['browser-after-stop'] = {
      available: bodyOf(after).available,
      activity: bodyOf(after).activity.map((entry: Record<string, unknown>) => [
        entry['action'],
        entry['summary'],
      ]),
    };
    await probe.call('browser-stop-wrong-method', 'GET', 'browser/stop');
    await probe.call('browser-screenshot-wrong-method', 'POST', 'browser/screenshot');
    await probe.call('browser-unknown-part', 'GET', 'browser/nothing');
    await probe.call('browser-stop-without-write-header', 'POST', 'browser/stop', undefined, {
      write: false,
    });
    await expectGolden(recorded(probe, values), 'library-browser-unavailable');
  });

  it('answers for a browser that is available', async () => {
    const probe = await start({ browserAvailable: () => true });
    const values: Record<string, unknown> = {};
    const reply = await probe.call('browser-available', 'GET', 'browser');
    values['browser-available'] = bodyOf(reply);
    const shot = await probe.call('browser-screenshot-no-page', 'GET', 'browser/screenshot');
    values['browser-screenshot-no-page'] = bodyOf(shot);
    await expectGolden(recorded(probe, values), 'library-browser-available');
  });
});
