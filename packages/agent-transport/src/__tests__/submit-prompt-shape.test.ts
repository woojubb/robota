/**
 * A `submit` prompt that is not a string must not reach the session.
 *
 * Two checks refuse one, and either alone is enough for these cases: the frame decoder, which takes
 * only a string as `prompt`, and the submit handler's own TYPE check. A falsy check there would not
 * do by itself, because `{}`, `[]` and `42` are truthy.
 *
 * It matters for this field because the value does not stop at the session: it is emitted as
 * `user_message`, and `session-events.ts` delivers `{ type: 'user_message', content, … }` —
 * declared `content: string` — to EVERY attached client, not only the sender. Unguarded, it would
 * let a client put a shape-invalid value into a typed frame delivered to its peers.
 */

import { describe, expect, it, vi } from 'vitest';
import { createTestInteractiveSession } from '@robota-sdk/agent-interface/session/testing';

import { createOutboundDelivery } from '../outbound-delivery.js';
import { createSessionMessageHandler } from '../session-message-handler.js';

import type { TServerMessage } from '../wire-messages.js';

function setup() {
  const submit = vi.fn().mockResolvedValue({ turnId: 't1', completed: Promise.resolve() });
  // The published conformant double, not a cast: a hand-rolled object asserted to be an
  // `IInteractiveSession` is a partial re-implementation nothing checks against the real contract.
  const session = Object.assign(createTestInteractiveSession(), { submit });
  const sent: TServerMessage[] = [];
  const { onMessage } = createSessionMessageHandler({
    session,
    deliver: createOutboundDelivery((msg) => sent.push(msg), vi.fn()),
  });
  return { submit, sent, onMessage };
}

describe('a non-string submit prompt is refused at the ingress', () => {
  it.each([
    ['an object', {}],
    ['an array', []],
    ['a number', 42],
    ['a boolean', true],
  ])('refuses %s — it is truthy, so the falsy guard passes it', (_label, prompt) => {
    const { submit, sent, onMessage } = setup();

    onMessage(JSON.stringify({ type: 'submit', prompt }));

    // The session must never see it: once it does, the value is re-emitted as `user_message` to
    // every attached client inside a frame whose `content` is declared `string`.
    expect(submit).not.toHaveBeenCalled();
    expect(sent.some((msg) => msg.type === 'protocol_error')).toBe(true);
  });

  it('still refuses an EMPTY prompt, which the falsy guard already caught', () => {
    // The control for the cases above: a check of the type alone would let `''` through, and none
    // of them would show it.
    const { submit, sent, onMessage } = setup();

    onMessage(JSON.stringify({ type: 'submit', prompt: '' }));

    expect(submit).not.toHaveBeenCalled();
    expect(sent.some((msg) => msg.type === 'protocol_error')).toBe(true);
  });

  it('still accepts a real string prompt, so the refusal is about shape and not about submitting', () => {
    const { submit, onMessage } = setup();

    onMessage(JSON.stringify({ type: 'submit', prompt: 'hello' }));

    expect(submit).toHaveBeenCalledTimes(1);
  });
});
