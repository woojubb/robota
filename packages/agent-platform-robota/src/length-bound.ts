import type { IAIProvider, TUniversalMessage } from '@robota-sdk/agent-core';
import { ExecutionError, type IUsage } from '@robota-sdk/agent-platform';

/** What the providers' APIs call it; the last one says only that a reply is not whole. */
const AT_LENGTH_BOUND = new Set(['length', 'max_tokens', 'incomplete']);

/** Whether a reply ended because it reached the most it may write, as its provider states it. */
export function reachedLengthBound(reply: TUniversalMessage | undefined): boolean {
  const { finishReason, stopReason } = reply?.metadata ?? {};
  return [finishReason, stopReason].some(
    (reason) => typeof reason === 'string' && AT_LENGTH_BOUND.has(reason),
  );
}

/**
 * A run whose model reached its bound before it wrote a word has no answer, so it fails and says why. A
 * reply does not show what used the bound up; a model that thinks first is what usually does.
 */
export function nothingWithinBound(
  capability: 'agent.run' | 'agent.turn',
  usage?: IUsage,
): ExecutionError {
  return new ExecutionError(
    'failed',
    'The model reached the most tokens it may write before it wrote any of its answer. Allow more with maxOutputTokens: what the model thinks before it answers counts against it too.',
    { reason: `${capability}/output-limit`, ...(usage ? { usage } : {}) },
  );
}

/** What becomes of one call, told to whoever was told that it began. */
export interface ICallObserver {
  replied(reply: TUniversalMessage): void;
  failed(error: unknown): void;
}

/**
 * The provider, telling `onCall` of each call before it is made: a session keeps a reply's text but not
 * why it ended, and may be done before a call it stopped has ended. The provider itself is left as it
 * is, so a host may share one between runs.
 */
export function observeCalls(
  provider: IAIProvider,
  onCall: (...args: Parameters<IAIProvider['chat']>) => ICallObserver | Promise<ICallObserver>,
): IAIProvider {
  return new Proxy(provider, {
    get(target, key) {
      const value: unknown = Reflect.get(target, key);
      if (key === 'chat')
        return async (...args: Parameters<IAIProvider['chat']>) => {
          const call = await onCall(...args);
          try {
            const reply = await target.chat(...args);
            call.replied(reply);
            return reply;
          } catch (error) {
            call.failed(error);
            throw error;
          }
        };
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}
