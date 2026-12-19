import { PlatformClient } from '@robota-sdk/agent-platform/client';
import { fakePlatform } from '@robota-sdk/agent-platform-robota/testing';
import { describe, expect, it } from 'vitest';

import { cleanRunDeletions } from '../run-cleanup';
import { createStore, remoteOf, RUN_SUBMISSION_LEASE_MS } from '../store';
import { harness, makeAgent, newTurnId, publishAgent, START, type IHarness } from './helpers';

function client(h: IHarness) {
  return new PlatformClient({
    baseUrl: 'https://platform.test',
    token: 'test-key',
    fetch: h.platform.fetch,
    pause: async () => undefined,
  });
}

async function clean(h: IHarness, platform = client(h)) {
  await cleanRunDeletions(remoteOf(h.store), platform, () => h.clock.now, h.deps.log);
}

async function publicAgent(h: IHarness, email = 'owner@x.com') {
  const cookie = await h.signIn(email);
  const agent = await makeAgent(h, cookie);
  await publishAgent(h, cookie, agent.id);
  return { cookie, agent };
}

async function say(h: IHarness, slug: string, turnId = newTurnId()) {
  const result = await h.call('POST', `/api/public/${slug}/messages`, {
    body: { text: 'Visitor words', turnId },
  });
  expect(result.status).toBe(202);
  return result.body as { id: string; conversationId: string };
}

describe('platform run cleanup', () => {
  it('captures finished and active runs before a conversation is erased and waits for active deletion', async () => {
    const h = harness();
    const { cookie, agent } = await publicAgent(h);
    const finished = await say(h, agent.slug);
    expect((await h.call('GET', `/api/turns/${finished.id}`)).body.status).toBe('done');
    h.platform.state.script = () => [{ pause: true }, { output: 'Later' }];
    const active = await say(h, agent.slug);
    const putCalls = h.platform.state.putCalls;

    for (const turn of [finished, active]) {
      expect(
        (
          await h.call('DELETE', `/api/agents/${agent.id}/conversations/${turn.conversationId}`, {
            cookie,
          })
        ).status,
      ).toBe(200);
      expect(h.store.getTurn(turn.id)).toBeUndefined();
      expect(h.platform.runs.has(turn.id)).toBe(true);
    }
    expect(h.store.dueRunDeletions(h.clock.now, 8).map((entry) => entry.id)).toEqual(
      [finished.id, active.id].sort(),
    );

    await clean(h);
    expect(h.platform.runs.has(finished.id)).toBe(false);
    expect(h.platform.runs.has(active.id)).toBe(true);
    expect(h.store.nextRunDeletionAt()).toBe(h.clock.now + 10_000);
    h.platform.resume(active.id);
    h.clock.now += 10_000;
    await clean(h);
    expect(h.platform.runs.has(active.id)).toBe(false);
    expect(h.store.nextRunDeletionAt()).toBeUndefined();
    expect(
      (
        await h.call('POST', `/api/public/${agent.slug}/messages`, {
          body: { text: 'Visitor words', turnId: finished.id },
        })
      ).status,
    ).toBe(404);
    expect(h.platform.state.putCalls).toBe(putCalls);
    expect(h.platform.state.answerBytes).toHaveLength(0);
  });

  it('keeps failed work across store recreation and retries without content in logs', async () => {
    const h = harness();
    const { cookie, agent } = await publicAgent(h);
    const turn = await say(h, agent.slug);
    await h.call('DELETE', `/api/agents/${agent.id}/conversations/${turn.conversationId}`, {
      cookie,
    });
    h.platform.state.down = true;
    await clean(h);
    expect(h.store.nextRunDeletionAt()).toBe(h.clock.now + 60_000);
    expect(JSON.stringify(h.logs)).not.toContain('Visitor words');
    expect(JSON.stringify(h.logs)).not.toContain('test-key');

    h.platform.state.down = false;
    const reopened = createStore(h.sql);
    h.clock.now += 60_000;
    await cleanRunDeletions(remoteOf(reopened), client(h), () => h.clock.now, h.deps.log);
    expect(reopened.nextRunDeletionAt()).toBeUndefined();
    expect(h.platform.runs.has(turn.id)).toBe(false);
    await cleanRunDeletions(remoteOf(reopened), client(h), () => h.clock.now, h.deps.log);
    expect(h.platform.state.putCalls).toBe(1);
  });

  it('captures every run through agent and account deletion without touching another owner', async () => {
    const h = harness();
    const { cookie, agent } = await publicAgent(h);
    const one = await say(h, agent.slug);
    const second = await makeAgent(h, cookie, { name: 'Second' });
    await publishAgent(h, cookie, second.id);
    const two = await say(h, second.slug);
    const other = await publicAgent(h, 'other@x.com');
    const kept = await say(h, other.agent.slug);

    expect((await h.call('DELETE', `/api/agents/${agent.id}`, { cookie })).status).toBe(200);
    expect(h.store.nextRunDeletionAt()).toBe(h.clock.now);
    expect((await h.call('DELETE', `/api/agents/${agent.id}`, { cookie })).status).toBe(404);
    expect((await h.call('DELETE', '/api/account', { cookie })).status).toBe(200);
    expect(
      h.store
        .dueRunDeletions(h.clock.now, 8)
        .map(({ id }) => id)
        .sort(),
    ).toEqual([one.id, two.id].sort());
    await clean(h);
    expect(h.platform.runs.has(one.id)).toBe(false);
    expect(h.platform.runs.has(two.id)).toBe(false);
    expect(h.platform.runs.has(kept.id)).toBe(true);
    expect(h.store.nextRunDeletionAt()).toBeUndefined();
  });

  it('waits for a submission already in flight and removes the run created after local deletion', async () => {
    const fake = fakePlatform();
    let release!: () => void;
    let started!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const atPut = new Promise<void>((resolve) => (started = resolve));
    const platform = new PlatformClient({
      baseUrl: 'https://platform.test',
      token: 'test-key',
      fetch: async (input, init) => {
        if (init?.method === 'PUT' && new URL(String(input)).pathname.startsWith('/v1/runs/')) {
          started();
          await gate;
        }
        return fake.fetch(input, init);
      },
    });
    const h = harness({ platform });
    const { cookie, agent } = await publicAgent(h);
    const id = newTurnId();
    const speaking = h.call('POST', `/api/public/${agent.slug}/messages`, {
      body: { text: 'Visitor words', turnId: id },
    });
    await atPut;
    const row = h.db.prepare('SELECT conversation_id FROM turns WHERE id = ?').get(id) as {
      conversation_id: string;
    };
    expect(
      (
        await h.call('DELETE', `/api/agents/${agent.id}/conversations/${row.conversation_id}`, {
          cookie,
        })
      ).status,
    ).toBe(200);
    expect(h.store.dueRunDeletions(h.clock.now, 8)).toHaveLength(0);
    expect(h.store.nextRunDeletionAt()).toBe(START + RUN_SUBMISSION_LEASE_MS);
    release();
    expect((await speaking).status).toBe(503);
    expect(h.store.dueRunDeletions(h.clock.now, 8).map(({ id: runId }) => runId)).toEqual([id]);
    expect(fake.runs.has(id)).toBe(true);
    await cleanRunDeletions(
      remoteOf(h.store),
      new PlatformClient({
        baseUrl: 'https://platform.test',
        token: 'test-key',
        fetch: fake.fetch,
      }),
      () => h.clock.now,
      h.deps.log,
    );
    expect(fake.runs.has(id)).toBe(false);
    expect(h.store.nextRunDeletionAt()).toBeUndefined();
  });

  it('refuses a submission that has not started when its turn is deleted', async () => {
    const h = harness();
    const { cookie, agent } = await publicAgent(h);
    const id = newTurnId();
    const begun = h.store.beginTurn({
      agentId: agent.id,
      newConversationId: 'deleted-conversation',
      turnId: id,
      text: 'Visitor words',
      tryout: false,
      now: h.clock.now,
    });
    expect(begun.kind).toBe('ok');
    expect(
      (
        await h.call('DELETE', `/api/agents/${agent.id}/conversations/deleted-conversation`, {
          cookie,
        })
      ).status,
    ).toBe(200);
    expect(h.store.beginRunSubmission(id)).toBe(false);
    await clean(h);
    expect(h.store.nextRunDeletionAt()).toBeUndefined();
    expect(h.platform.state.putCalls).toBe(0);
    expect(
      (
        await h.call('POST', `/api/public/${agent.slug}/messages`, {
          body: { text: 'Visitor words', turnId: id },
        })
      ).status,
    ).toBe(404);
  });

  it('does not answer a tool call after its conversation is deleted during a read', async () => {
    const fake = fakePlatform();
    fake.state.script = () => [
      { calls: [{ name: 'unknown_tool', arguments: {} }] },
      { output: 'Too late' },
    ];
    let h!: IHarness;
    let remove: (() => Promise<void>) | undefined;
    const platform = new PlatformClient({
      baseUrl: 'https://platform.test',
      token: 'test-key',
      fetch: async (input, init) => {
        if (init?.method === 'GET' && new URL(String(input)).pathname.startsWith('/v1/runs/')) {
          const pending = remove;
          remove = undefined;
          await pending?.();
        }
        return fake.fetch(input, init);
      },
    });
    h = harness({ platform });
    const { cookie, agent } = await publicAgent(h);
    const turn = await say(h, agent.slug);
    remove = async () => {
      const deleted = await h.call(
        'DELETE',
        `/api/agents/${agent.id}/conversations/${turn.conversationId}`,
        { cookie },
      );
      expect(deleted.status).toBe(200);
    };
    await h.call('GET', `/api/turns/${turn.id}`);
    expect(h.store.getTurn(turn.id)).toBeUndefined();
    expect(fake.state.answerBytes).toHaveLength(0);
    expect(fake.runs.get(turn.id)?.status).toBe('requires_action');
  });
});
