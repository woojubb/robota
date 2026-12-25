// @runs-on darwin (and Linux): process start, pipes and ownership differ by platform.
import { once } from 'node:events';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { createKeyring, createRuntimeIdentity, openOwnerHandover, startSpawnerExchange } from '@robota-sdk/agent-keyring';
import { afterEach, expect, it } from 'vitest';

import { KeyHolder, RuntimeCustody, ensurePrivateDirectory, openRegisteredOwnerLink, openRegisteredSpawnerLink } from '@robota-sdk/agent-local-host';
import { createSupervisedTestRoot, startControlEndpoint } from '@robota-sdk/agent-local-host/testing';
import { NO_TIMEOUT } from '../../__tests__/helpers/start-deadline.js';
import { createMemoryKeyringStore, FIXTURE_PASSPHRASE, fixtureKeyring } from '../../secure/__tests__/helpers.js';
import { startSupervisedControl, type ISupervisedControl } from '../supervised-session-control.js';

const ID = '7bf9bc27-d773-4e88-b88f-f7a43e9eb1f4';
const removals: (() => void)[] = [];
const controls: ISupervisedControl[] = [];
const links: { close(): void }[] = [];
afterEach(async () => {
  for (const link of links.splice(0)) link.close();
  for (const control of controls.splice(0)) await control.close();
  for (const remove of removals.splice(0)) remove();
});

// Each opening below that reaches the runtime has ten seconds, whatever the test allows: the `agent-transport`
// release that `agent-local-host` is pinned to takes no limit. Once the pin takes one,
// `openRegisteredOwnerLink` and `openRegisteredSpawnerLink` must pass it on and the cases must give the longest
// there is, as the first gives the serving side.
it('opens a spawner and then its certified owner only for the selected runtime registration', async () => {
  const { root, remove } = createSupervisedTestRoot();
  removals.push(remove);
  const { keyring } = await fixtureKeyring();
  const owner = await openOwnerHandover(keyring, { type: 'passphrase', passphrase: FIXTURE_PASSPHRASE });
  try {
    const identity = createRuntimeIdentity();
    const exchange = startSpawnerExchange();
    const { spawnerKey, instancePublicKey } = exchange.complete(identity.answerSpawnerExchange(exchange.message));
    const holder = new KeyHolder({ store: createMemoryKeyringStore(keyring), policy: { idleMs: 0 } });
    const custody = new RuntimeCustody({ identity, holder, attachTarget: { session: {} as never }, handshakeTimeoutMs: NO_TIMEOUT.timeoutMs });
    controls.push(await startSupervisedControl({ id: ID, root, onStop: () => {}, admission: custody.admission }));
    const file = join(root, ID, 'state.json');
    const registration = JSON.parse(readFileSync(file, 'utf8'));
    const expected = { root, id: ID, generation: registration.generation };

    // A stale displayed row never reaches the runtime.
    await expect(openRegisteredSpawnerLink({ ...expected, generation: 'A'.repeat(22), spawnerKey, instancePublicKey })).rejects.toThrow(/changed/i);
    // Even a forged registration with the right process and a different generation cannot redirect the link.
    writeFileSync(file, JSON.stringify({ ...registration, generation: 'A'.repeat(22) }), { mode: 0o600 });
    await expect(openRegisteredSpawnerLink({ ...expected, generation: 'A'.repeat(22), spawnerKey, instancePublicKey })).rejects.toThrow(/binding|registration/i);
    writeFileSync(file, JSON.stringify(registration), { mode: 0o600 });

    const spawner = await openRegisteredSpawnerLink({ ...expected, spawnerKey, instancePublicKey });
    links.push(spawner);
    expect(spawner.binding).toEqual({ runtimeId: ID, generation: expected.generation });
    await spawner.installTrustRoot(owner.certify(spawner.instancePublicKey, spawner.binding));
    await spawner.closed;
    const other = await createKeyring({ passphrase: 'other correct passphrase' });
    other.unlocked.lock();
    const stranger = await openOwnerHandover(other.keyring, { type: 'passphrase', passphrase: 'other correct passphrase' });
    try {
      await expect(openRegisteredOwnerLink({ ...expected, handover: stranger })).rejects.toThrow(/does not certify/i);
    } finally {
      stranger.dispose();
    }
    writeFileSync(file, JSON.stringify({ ...registration, generation: 'A'.repeat(22) }), { mode: 0o600 });
    await expect(openRegisteredOwnerLink({ ...expected, generation: 'A'.repeat(22), handover: owner })).rejects.toThrow(/binding|registration/i);
    writeFileSync(file, JSON.stringify(registration), { mode: 0o600 });
    const aborted = new AbortController();
    aborted.abort();
    await expect(openRegisteredOwnerLink({ ...expected, handover: owner, signal: aborted.signal })).rejects.toThrow();
    const client = await openRegisteredOwnerLink({ ...expected, handover: owner });
    links.push(client);
    expect(client.binding).toEqual({ runtimeId: ID, generation: expected.generation });
    expect((await client.control({ command: 'status', fields: {} })).status).toBe('running');
  } finally {
    owner.dispose();
  }
});

it('cancels a stalled handshake and closes its socket', async () => {
  const { root, remove } = createSupervisedTestRoot();
  removals.push(remove);
  ensurePrivateDirectory(root);
  const { keyring } = await fixtureKeyring();
  const owner = await openOwnerHandover(keyring, { type: 'passphrase', passphrase: FIXTURE_PASSPHRASE });
  const aborter = new AbortController();
  // Takes the request for a link and never answers the handshake behind it.
  let closed: Promise<unknown> | undefined;
  const endpoint = await startControlEndpoint({
    root,
    id: ID,
    answer: () => {
      closed = once(endpoint.connections[0]!, 'close');
      aborter.abort();
      return new Promise(() => undefined);
    },
  });
  try {
    await expect(openRegisteredOwnerLink({ root, id: ID, generation: endpoint.generation, handover: owner, signal: aborter.signal })).rejects.toThrow();
    expect(closed).toBeDefined();
    await closed;
  } finally {
    owner.dispose();
    await endpoint.close();
  }
});
