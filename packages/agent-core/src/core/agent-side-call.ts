/**
 * Side calls: provider requests an agent makes beside its own rounds, for a stated purpose.
 *
 * A side call goes through the same `callProvider` a round does, so it is journaled when asked,
 * settled as the adapter attested, and observed exactly once. What is specific to it is that it
 * belongs to no run: the agent keeps the calls still outstanding, and the next run waits for them,
 * so a cost that settles late is never missed by what the run does next.
 */

import { createAbortError } from '../utils/abort-classification';
import { randomId } from '../utils/random-id';
import { callProvider } from '../services/provider-call';
import { ProviderCallJoin } from '../services/provider-call-join';
import { callProviderWithIdleTimeout } from '../services/execution-provider-call';

import type { IAIProvider } from '../interfaces/provider';
import type { TUniversalMessage } from '../interfaces/messages';
import type { ISideCallRequest } from '../interfaces/side-call';
import type { IModelFallbackNotice } from '../interfaces/model-fallback';
import type { IModelRef } from '../interfaces/role-model';

const MAX_PURPOSE_CHARS = 128;

/** The side calls an agent has started and not yet seen settle, and the costs still on their way. */
export class SideCallLedger {
  private readonly outstanding = new Set<Promise<unknown>>();
  /** The calls that answered whose charge is pending; the next admission waits for them too. */
  readonly costs = new ProviderCallJoin();

  /** Hold `work` until it settles, however it settles. */
  track<T>(work: Promise<T>): Promise<T> {
    const entry = work.then(
      () => undefined,
      () => undefined,
    );
    this.outstanding.add(entry);
    void entry.then(() => this.outstanding.delete(entry));
    return work;
  }

  /** Resolve once every side call started so far has settled; cancelling stops the wait. */
  async settled(signal?: AbortSignal): Promise<void> {
    if (this.outstanding.size === 0 && this.costs.idle) return;
    const waiting = Promise.all([...this.outstanding])
      .then(() => this.costs.wait())
      .then(() => undefined);
    if (signal === undefined) return waiting;
    signal.throwIfAborted();
    let onAbort: (() => void) | undefined;
    const cancelled = new Promise<never>((_, reject) => {
      onAbort = () => reject(createAbortError('Run aborted while a side call was outstanding'));
      signal.addEventListener('abort', onAbort, { once: true });
    });
    try {
      await Promise.race([waiting, cancelled]);
    } finally {
      if (onAbort !== undefined) signal.removeEventListener('abort', onAbort);
    }
  }
}

function purposeOf(purpose: string): string {
  if (
    purpose.length === 0 ||
    purpose.length > MAX_PURPOSE_CHARS ||
    [...purpose].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)
  )
    throw new Error(
      `A side call needs a purpose of 1 to ${MAX_PURPOSE_CHARS} printable characters`,
    );
  return purpose;
}

/**
 * Make one side call on `provider`. It is bounded by the agent's configured provider timeout as a
 * round is, so a call that never answers still settles and releases the next run.
 */
export async function runSideCall(
  conversationId: string,
  provider: IAIProvider,
  purpose: string,
  request: ISideCallRequest,
  costs: ProviderCallJoin,
  timeoutMs?: number,
): Promise<TUniversalMessage> {
  const stated = purposeOf(purpose);
  const executionId = request.options.executionId ?? randomId();
  const asked = request.options.model;
  let route: IModelRef | undefined =
    asked === undefined
      ? undefined
      : (provider.resolveModelRoute?.(asked, executionId) ?? {
          provider: provider.name,
          model: asked,
        });
  // A reply that names the model which answered is how a call that asked for none is attributed.
  let answered: string | undefined;
  const options = {
    ...request.options,
    executionId,
    onModelFallback: (notice: IModelFallbackNotice) => {
      route = { ...notice.to };
      request.options.onModelFallback?.(notice);
    },
  };
  const result = await callProvider(
    {
      source: { kind: 'side', purpose: stated },
      executionId,
      conversationId,
      ...(request.options.signal !== undefined && { signal: request.options.signal }),
      ...(request.journal !== undefined && { journal: { journal: request.journal } }),
      route: (dispatched) => {
        const modelId = route?.model ?? answered ?? dispatched ?? asked;
        return {
          providerId: route?.provider ?? provider.name,
          ...(modelId !== undefined && { modelId }),
        };
      },
      ...(request.onExecutionEvent !== undefined && { emit: request.onExecutionEvent }),
    },
    async (call) => {
      const response = await callProviderWithIdleTimeout(
        (messages, chatOptions) =>
          call.invoke(
            (adapterMessages, adapterOptions) => provider.chat(adapterMessages, adapterOptions),
            messages,
            chatOptions,
          ),
        request.messages,
        options,
        timeoutMs,
        call.journaled,
      );
      const model = response.metadata?.['model'];
      if (typeof model === 'string' && model.trim() !== '') answered = model;
      return response;
    },
  );
  costs.track(result.settled);
  return result.reply;
}
