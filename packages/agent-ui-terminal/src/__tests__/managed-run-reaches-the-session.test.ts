/**
 * A managed provider, its durable journal and its helper provider reach the session. The render
 * projection copies field by field, and a spread skips the excess-property check, so a field dropped
 * on the way compiles and silently leaves the managed turn without a journal. Without them nothing
 * changes: no key is added anywhere along the way.
 */

import { describe, expect, it } from 'vitest';

import { toChannelOptions } from '../render.js';
import { buildTuiSessionOptions } from '../tui-session-options.js';
import { createTestFrameworkHost } from '@robota-sdk/agent-framework/testing';

import type { IRenderOptions } from '../render.js';

const testHost = createTestFrameworkHost();

const managedProvider = { name: 'managed' } as never;
const journals = { name: 'journals' } as never;
const helper = { name: 'helper' } as never;

const base = { host: testHost, cwd: '/work', provider: managedProvider };

describe('a managed run on the interactive terminal', () => {
  it('carries the provider, the journal and the helper into the channel and the session options', () => {
    const options = {
      ...base,
      executionJournals: journals,
      helperProvider: helper,
      providerOwnership: 'borrowed',
    } as unknown as IRenderOptions;

    const channel = toChannelOptions(options);

    expect(channel.executionJournals).toBe(journals);
    expect(channel.helperProvider).toBe(helper);
    expect(channel.providerOwnership).toBe('borrowed');
    const session = buildTuiSessionOptions(channel);
    expect(session).toMatchObject({
      provider: managedProvider,
      executionJournals: journals,
      helperProvider: helper,
      providerOwnership: 'borrowed',
    });
  });

  it('adds neither key when the run has no journal and no helper', () => {
    const channel = toChannelOptions(base as unknown as IRenderOptions);

    expect('executionJournals' in channel).toBe(false);
    expect('helperProvider' in channel).toBe(false);
    const session = buildTuiSessionOptions(channel);
    expect('executionJournals' in session).toBe(false);
    expect('helperProvider' in session).toBe(false);
    expect('providerOwnership' in session).toBe(false);
  });
});
