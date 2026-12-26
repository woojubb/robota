/**
 * One provider call, honouring the run's cancellation signal and the configured idle timeout.
 *
 * Split out of `execution-round-provider.ts`, which had grown two responsibilities: ASSEMBLING a
 * request (what options, which transport, which tools this model may have) and MAKING one safely
 * (abort propagation, idle detection, listener cleanup). They change for different reasons.
 *
 * Exported so every provider call in the execution turn goes through one implementation, so
 * no call, the forced-summary call included, is built by hand and silently lacks either guard.
 */

import type { TUniversalMessage } from '../interfaces/messages';
import type { IChatOptions } from '../interfaces/provider';
import { createAbortError } from '../utils/abort-classification';
import { ExecutionJournalError } from '../utils/execution-journal-error';
import { ExecutionRefusedError } from '../utils/execution-refused-error';
import { LONGEST_TIMER_MS } from '../utils/timer-limit';

type TProviderChat = (
  messages: TUniversalMessage[],
  options: IChatOptions,
) => Promise<TUniversalMessage>;

/**
 * Call a provider honouring the run's cancellation signal and the configured idle timeout.
 *
 * Exported so that every provider call in the execution turn goes through one implementation --
 * The forced-summary call was the last one built by hand, and it silently had neither.
 */
export async function callProviderWithIdleTimeout(
  chat: TProviderChat,
  messages: TUniversalMessage[],
  options: IChatOptions,
  timeoutMs: number | undefined,
  awaitProviderSettlement = false,
): Promise<TUniversalMessage> {
  const normalizedTimeoutMs = normalizeTimeoutMs(timeoutMs);
  const upstreamSignal = options.signal;
  if (normalizedTimeoutMs === undefined && upstreamSignal === undefined) {
    return chat(messages, options);
  }
  if (upstreamSignal?.aborted) {
    throw createAbortError();
  }

  const controller = new AbortController();
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let settled = false;
  let providerCall: Promise<TUniversalMessage> | undefined;
  let rejectGuard: ((reason: Error) => void) | undefined;

  const clearIdleTimer = (): void => {
    if (idleTimer !== undefined) {
      clearTimeout(idleTimer);
      idleTimer = undefined;
    }
  };

  const failWith = (error: Error): void => {
    if (settled) return;
    settled = true;
    rejectGuard?.(error);
    controller.abort(error);
  };

  const resetIdleTimer = (): void => {
    if (normalizedTimeoutMs === undefined || settled) return;
    clearIdleTimer();
    idleTimer = setTimeout(() => {
      failWith(new Error(`Provider call idle timeout after ${normalizedTimeoutMs}ms`));
    }, normalizedTimeoutMs);
  };

  const handleUpstreamAbort = (): void => {
    failWith(createAbortError());
  };
  upstreamSignal?.addEventListener('abort', handleUpstreamAbort, { once: true });

  const originalOnTextDelta = options.onTextDelta;
  const originalOnThinkingDelta = options.onThinkingDelta;
  const originalOnRawPayload = options.onProviderNativeRawPayload;
  const originalOnConnectionActivity = options.onConnectionActivity;
  const guardedOptions: IChatOptions = {
    ...options,
    signal: controller.signal,
    ...(originalOnTextDelta !== undefined
      ? {
          onTextDelta: (delta: string): void => {
            resetIdleTimer();
            originalOnTextDelta(delta);
          },
        }
      : {}),
    // A model that is only thinking is still working: its reasoning text keeps the call alive
    // whether or not anyone listens to it, as reply text does.
    onThinkingDelta: (delta: string): void => {
      resetIdleTimer();
      originalOnThinkingDelta?.(delta);
    },
    // Neither is a stream silent that carries no text: a long tool input sends events for minutes
    // before the first delta anyone reads, and a hidden thought only keeps the connection alive.
    onProviderNativeRawPayload: (payload): void => {
      resetIdleTimer();
      originalOnRawPayload?.(payload);
    },
    onConnectionActivity: (): void => {
      resetIdleTimer();
      originalOnConnectionActivity?.();
    },
  };

  resetIdleTimer();

  try {
    const guard = new Promise<never>((_, reject) => {
      rejectGuard = reject;
    });
    // Install the guard before entering provider code, which can synchronously abort.
    providerCall = (async () => chat(messages, guardedOptions))();
    return await Promise.race([providerCall, guard]);
  } finally {
    settled = true;
    clearIdleTimer();
    upstreamSignal?.removeEventListener('abort', handleUpstreamAbort);
    // Preserve the guard outcome even if the provider later succeeds or rejects.
    if (awaitProviderSettlement && providerCall)
      await providerCall.then(
        () => {},
        (error: unknown) => {
          // Cancellation must not turn failed persistence into a successful interrupted result.
          if (error instanceof ExecutionJournalError || error instanceof ExecutionRefusedError)
            throw error;
        },
      );
  }
}

/**
 * The one reading of a configured idle bound: a finite positive number of milliseconds, else none.
 * One that is longer than a timer holds is read as the longest a timer does, because the timer would
 * otherwise end the call at once.
 */
export function normalizeTimeoutMs(timeoutMs: number | undefined): number | undefined {
  if (timeoutMs === undefined || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return undefined;
  }
  return Math.min(timeoutMs, LONGEST_TIMER_MS);
}
