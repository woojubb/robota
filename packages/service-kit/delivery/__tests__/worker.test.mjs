import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { deliverWorker, missingSecrets } from '../index.mjs';

const app = mkdtempSync(join(tmpdir(), 'deliver-'));
writeFileSync(join(app, 'store.ts'), 'export const SCHEMA_VERSION = 3;\n');
afterAll(() => rmSync(app, { recursive: true, force: true }));

const listed = (...names) => JSON.stringify(names.map((name) => ({ name, type: 'secret_text' })));

/** A delivery with a world a test holds in its hands. `done` is what happened, in order. */
function delivery({
  health = { ok: true, schema: 3 },
  dirty = '',
  account = new Error('no login'),
  ...service
} = {}) {
  const done = [];
  const outside = {
    read(command, args) {
      if (command === 'git') return args[0] === 'status' ? dirty : 'c0ffee\n';
      done.push(args.slice(1).join(' '));
      if (account instanceof Error) throw account;
      return account;
    },
    run: (_command, args) => void done.push(args.slice(1).join(' ')),
    ask: (site) => {
      done.push(`ask ${site}`);
      return Promise.resolve({ status: 200, body: health });
    },
    wait: (site, schema, { within }) => {
      done.push(`wait ${site} ${schema} ${within ?? 'as usual'}`);
      return Promise.resolve();
    },
    say: (line) => void done.push(line),
  };
  const run = (...args) =>
    deliverWorker(
      {
        app,
        targets: {
          staging: { env: 'staging', site: 'https://staging.test' },
          production: { env: '', site: 'https://live.test', former: 'https://former.test' },
        },
        schemaFile: 'store.ts',
        check: ({ site }) => {
          done.push(`check ${site}`);
          return Promise.resolve('answered');
        },
        ...service,
      },
      { args, outside },
    );
  return { done, run };
}
const deploy = (env) => `wrangler@4.171.0 deploy --env ${env} --message commit c0ffee`;

describe('a delivery', () => {
  it('builds, deploys the commit, waits for it and asks the live site', async () => {
    const { done, run } = delivery();
    await run('--env=staging');
    expect(done).toEqual([
      'ask https://staging.test',
      'vite build',
      deploy('staging'),
      'wait https://staging.test 3 as usual',
      'check https://staging.test',
      'staging: c0ffee delivered: answered',
    ]);
  });

  it('waits longer where nobody, or another service, answered before', async () => {
    for (const service of [
      { health: {} },
      { health: { ok: true, schema: 99 }, ours: () => false },
    ]) {
      const { done, run } = delivery(service);
      await run('--env=production');
      expect(done).toContain('wait https://live.test 3 300000');
    }
  });

  it('wants one environment by its name, and a clean checkout', async () => {
    for (const args of [[], ['--env=other'], ['--env=staging', 'x'], ['--dry-run']])
      await expect(delivery().run(...args)).rejects.toThrow(/--env=staging or --env=production/u);
    const { done, run } = delivery({ dirty: ' M file' });
    await expect(run('--env=staging')).rejects.toThrow('clean checkout');
    expect(done).toEqual([]);
  });

  it('changes nothing when the live store is newer', async () => {
    const { done, run } = delivery({ health: { ok: true, schema: 4 } });
    await expect(run('--env=staging')).rejects.toThrow(/staging: .*schema 4.*writes 3/u);
    expect(done).toEqual(['ask https://staging.test']);
  });

  it('changes nothing when what the service asks for first does not hold', async () => {
    const seen = [];
    const { done, run } = delivery({
      before: (target) => {
        seen.push(target.former);
        return Promise.reject(new Error('nobody there'));
      },
    });
    await expect(run('--env=production')).rejects.toThrow('nobody there');
    expect(seen).toEqual(['https://former.test']);
    expect(done).toEqual(['ask https://live.test']);
  });

  it('rehearsed, does everything the account is not needed for and delivers nothing', async () => {
    const { done, run } = delivery({ secrets: { needed: ['KEY'], help: 'README' } });
    await run('--env=production', '--dry-run');
    expect(done).toEqual([
      'ask https://live.test',
      'vite build',
      `${deploy('')} --dry-run`,
      'production: c0ffee could be delivered; nothing was',
    ]);
  });
});

describe('the secrets of the Worker', () => {
  const secrets = { needed: ['KEY', 'SECRET'], help: 'README, "Secrets"' };

  it('are found missing by their names', () => {
    expect(missingSecrets(listed('SECRET', 'OTHER'), secrets.needed)).toEqual(['KEY']);
    expect(missingSecrets(listed('OTHER', 'SECRET', 'KEY'), secrets.needed)).toEqual([]);
    expect(missingSecrets(listed(), secrets.needed)).toEqual(secrets.needed);
  });

  it('are looked at before anything is built', async () => {
    const { done, run } = delivery({ secrets, account: listed('KEY', 'SECRET') });
    await run('--env=production');
    expect(done.slice(0, 3)).toEqual([
      'ask https://live.test',
      'wrangler@4.171.0 secret list --env ',
      'vite build',
    ]);
    for (const [account, said] of [
      [listed('KEY'), 'production: the Worker lacks SECRET (README, "Secrets")'],
      [new Error('no such Worker'), /cannot be read.*README, "Secrets"/u],
    ]) {
      const lacking = delivery({ secrets, account });
      await expect(lacking.run('--env=production')).rejects.toThrow(said);
      expect(lacking.done).not.toContain('vite build');
    }
  });

  it('are not asked for by a service that names none', async () => {
    const { done, run } = delivery();
    await run('--env=staging');
    expect(done.join()).not.toContain('secret');
  });
});
