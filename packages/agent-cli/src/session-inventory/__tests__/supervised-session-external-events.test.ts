import { createInventoryRuntime as createTestProductRuntime } from './product-runtime.js';
import { type ChildProcess } from 'node:child_process';
import {
  closeSync,
  fstatSync,
  openSync,
  readdirSync,
  readFileSync,
} from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { stopSupervisedSession } from '@robota-sdk/agent-local-host';
import { createSupervisedTestRoot } from '@robota-sdk/agent-local-host/testing';
import { describe, expect, it } from 'vitest';

import { createChildEnvironment, stopRuntime } from '../../__tests__/helpers/real-runtime.js';
import {
  listSupervisedExternalEvents,
  listSupervisedSessions,
  revokeSupervisedExternalEventGrant,
} from '../supervised-session-control.js';
import { launchSupervisedSession } from '../supervised-session-launch.js';

import type { IExternalEventGrant } from '@robota-sdk/agent-interface/transport';

const fixture = fileURLToPath(new URL('./fixtures/supervised-serve-fixture.ts', import.meta.url));
const lossyFixture = fileURLToPath(
  new URL('./fixtures/supervised-lossy-grants.mjs', import.meta.url),
);
const PRINCIPAL = 'PRINCIPAL-VALUE-MUST-NOT-APPEAR';

function grant(grantId: string): IExternalEventGrant {
  return {
    grantId,
    verifier: {
      issuer: 'https://issuer.example',
      resource: `https://test-product.example/events/${grantId}`,
      algorithms: ['ES256'],
      requiredScopes: ['test-product.events.submit'],
      allowedClients: [PRINCIPAL],
    },
    kinds: ['message'],
  };
}

const EMPTY = { accepted: 0, refused: {}, settled: {} };

function post(
  port: number,
  grantId: string,
  token?: string,
): Promise<{ status: number; body: string; challenge?: string }> {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({ kind: 'message', conversationId: 'c', content: 'hello' });
    const req = request(
      {
        host: '127.0.0.1',
        port,
        method: 'POST',
        path: `/events/${grantId}`,
        headers: {
          host: 'test-product.example',
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(body),
          ...(token !== undefined ? { authorization: `Bearer ${token}` } : {}),
        },
      },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          text += chunk;
        });
        res.on('end', () => {
          const challenge = res.headers['www-authenticate'];
          resolve({
            status: res.statusCode ?? 0,
            body: text,
            ...(typeof challenge === 'string' ? { challenge } : {}),
          });
        });
      },
    );
    req.on('error', reject);
    req.end(body);
  });
}

describe('external event grants on a supervised session', () => {
  it('opens exactly the grants it was handed, lists them without principals, and revokes one', async ({ signal: deadline }) => {
    const { scratch, root, remove } = createSupervisedTestRoot();
    let id: string | undefined;
    try {
      const started = await launchSupervisedSession(process.cwd(), { productRuntime: createTestProductRuntime(),
        deadline,
        entrypoint: fixture,
        execArgs: ['--import', 'tsx', '--conditions=product-source'],
        env: createChildEnvironment(scratch, { PRODUCT_TEST_SUPERVISED_ROOT: root }),
        root,
        grants: [grant('ci'), grant('chat')],
        // Any port: the runtime says which one it is bound to.
        eventEndpoint: { port: 0 },
      });
      id = started.id;
      const port = started.eventPort;
      if (port === undefined) throw new Error('the runtime reported no port');
      // The handoff is read and deleted before readiness; only the registration remains.
      expect(readdirSync(root).filter((name) => name.includes('grants'))).toEqual([]);
      expect(await listSupervisedExternalEvents(id, root, undefined, { deadline })).toEqual([
        { grantId: 'ci', principal: 'client', state: 'open', counters: EMPTY },
        { grantId: 'chat', principal: 'client', state: 'open', counters: EMPTY },
      ]);
      // The endpoint listens on loopback at the reported port and speaks for each grant.
      const missing = await post(port, 'ci');
      expect(missing).toMatchObject({ status: 401, body: '' });
      expect(missing.challenge).toBe(
        'Bearer resource_metadata="https://test-product.example/.well-known/oauth-protected-resource/events/ci"',
      );
      expect(await post(port, 'nope', 'x')).toMatchObject({ status: 404, body: '' });
      expect(await post(port, 'ci', 'not-a-token')).toMatchObject({ status: 401, body: '' });
      await revokeSupervisedExternalEventGrant(id, 'ci', root, undefined, { deadline });
      // Revoked, yet a caller without a valid token sees exactly what a live grant answers.
      expect(await post(port, 'ci', 'not-a-token')).toMatchObject({ status: 401, body: '' });
      // Refusals outlive the process in an owner-only trail that holds no token or content.
      // One open, so the mode checked and the text read belong to the same file.
      // 0o600 is a no-op without O_CREAT; it states an owner-only mode for static analysis.
      const trailFd = openSync(join(root, 'audit', `${id}.jsonl`), 'r', 0o600);
      let trail: string;
      try {
        expect(fstatSync(trailFd).mode & 0o777).toBe(0o600);
        trail = readFileSync(trailFd, 'utf8');
      } finally {
        closeSync(trailFd);
      }
      const records = trail
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as Record<string, unknown>);
      expect(records.map((record) => record['refusal'])).toEqual([
        'missing-token',
        'unknown-grant',
        'malformed',
        'malformed',
      ]);
      expect(trail).not.toMatch(/not-a-token|hello|PRINCIPAL/);
      await expect(revokeSupervisedExternalEventGrant(id, 'nope', root, undefined, { deadline })).rejects.toThrow(
        /holds no external event grant nope/,
      );
      expect(
        await listSupervisedSessions(root, undefined, { deadline, includeExternalEvents: true }),
      ).toEqual([
        expect.objectContaining({
          id,
          externalEvents: [
            {
              grantId: 'ci',
              state: 'revoked',
              counters: {
                accepted: 0,
                refused: { 'missing-token': 1, malformed: 2 },
                settled: {},
              },
            },
            { grantId: 'chat', state: 'open', counters: EMPTY },
          ],
        }),
      ]);
      const listed = JSON.stringify(
        await listSupervisedSessions(root, undefined, { deadline, includeExternalEvents: true }),
      );
      expect(listed).not.toContain(PRINCIPAL);
      expect(listed).not.toContain('issuer.example');
      expect(JSON.stringify(await listSupervisedSessions(root, undefined, { deadline }))).not.toContain('externalEvents');
      expect(readFileSync(join(root, id, 'state.json'), 'utf8')).not.toContain(PRINCIPAL);
      await stopRuntime(id, root, deadline);
    } finally {
      if (id) {
        try {
          await stopSupervisedSession(id, root);
        } catch {
          /* already stopped */
        }
      }
      remove();
    }
  }, 60_000);

  it('fails the start with a content-free reason when the session refuses a grant, leaving no child', async ({ signal: deadline }) => {
    const { scratch, root, remove } = createSupervisedTestRoot();
    let child: ChildProcess | undefined;
    try {
      let message = '';
      try {
        await launchSupervisedSession(process.cwd(), { productRuntime: createTestProductRuntime(),
          deadline,
          entrypoint: fixture,
          execArgs: ['--import', 'tsx', '--conditions=product-source'],
          env: createChildEnvironment(scratch, {
            PRODUCT_TEST_SUPERVISED_ROOT: root,
            PRODUCT_TEST_PERMISSION_MODE: 'bypassPermissions',
          }),
          root,
          grants: [grant('ci')],
          eventEndpoint: { port: 0 },
          onSpawn: (spawned) => {
            child = spawned;
          },
        });
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toBe('grant ci: refused by the session.');
      expect(child?.exitCode !== null || child?.signalCode !== null).toBe(true);
      expect(await listSupervisedSessions(root)).toEqual([]);
      expect(readdirSync(root).filter((name) => name.includes('grants'))).toEqual([]);
    } finally {
      if (child?.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      remove();
    }
  }, 60_000);

  it('refuses a start whose child reports other grants than it was handed', async ({ signal: deadline }) => {
    const { scratch, root, remove } = createSupervisedTestRoot();
    let child: ChildProcess | undefined;
    try {
      await expect(
        launchSupervisedSession(process.cwd(), { productRuntime: createTestProductRuntime(),
          deadline,
          entrypoint: lossyFixture,
          execArgs: [],
          env: createChildEnvironment(scratch),
          root,
          grants: [grant('ci')],
          eventEndpoint: { port: 0 },
          onSpawn: (spawned) => {
            child = spawned;
          },
        }),
      ).rejects.toThrow(/did not open exactly the external event grants/);
      expect(child?.exitCode !== null || child?.signalCode !== null).toBe(true);
      expect(readdirSync(root).filter((name) => name.includes('grants'))).toEqual([]);
    } finally {
      if (child?.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      remove();
    }
  }, 30_000);
});
