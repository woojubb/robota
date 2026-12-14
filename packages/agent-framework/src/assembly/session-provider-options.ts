/**
 * The one execution value of a session's options.
 *
 * A session runs on a model-step provider, or on a managed one that runs the whole turn itself and
 * cannot exist without the durable journals its turns are recorded in. That pair is one value: every
 * layer that carries it intersects this type instead of re-declaring its fields, so a host cannot
 * name a managed provider and no journal store, or a helper beside a provider that needs none, at
 * any layer.
 */

import { isManagedRunProvider } from '@robota-sdk/agent-core';

import type { IAIProvider, IManagedRunProvider, TProviderOwnership } from '@robota-sdk/agent-core';
import type { IExecutionJournalStore } from '@robota-sdk/agent-session';

/** What a host composes beside a model-step provider. */
export interface ISessionExecutionOptions {
  /** Durable execution journals kept beside the session records: they find an execution a managed run left unfinished. */
  readonly journals?: IExecutionJournalStore;
  /** `'borrowed'` when the host that built the provider closes it. */
  readonly providerOwnership?: TProviderOwnership;
  /** A model-step provider runs its own side requests; only a managed run is given a helper. */
  readonly helperProvider?: never;
}

/** What a managed run cannot exist without, and what only it may carry. */
export interface IManagedSessionExecutionOptions {
  readonly journals: IExecutionJournalStore;
  readonly providerOwnership?: TProviderOwnership;
  /** Model-step provider for the host's side requests; never inferred. */
  readonly helperProvider?: IAIProvider;
}

type TManagedProviderOptions = {
  readonly provider: IManagedRunProvider;
  readonly execution: IManagedSessionExecutionOptions;
};

export type TSessionProviderOptions =
  | { readonly provider: IAIProvider; readonly execution?: ISessionExecutionOptions }
  | TManagedProviderOptions;

/**
 * A host that hands over a Session it already built names no provider, or the seam in full: the
 * built Session holds the provider, and the options only add what the interactive layer needs beside it.
 */
export type TInjectedSessionProviderOptions =
  TSessionProviderOptions | { readonly provider?: undefined; readonly execution?: undefined };

function isManagedProviderOptions(
  options: TSessionProviderOptions,
): options is TManagedProviderOptions {
  return isManagedRunProvider(options.provider);
}

/**
 * The seam's own fields of an options object, for a layer that builds the next layer's options from
 * its own. The provider and the execution object are the same references, never copies, and a field
 * the options do not carry stays absent.
 */
export function sessionProviderOptions(options: TSessionProviderOptions): TSessionProviderOptions {
  if (isManagedProviderOptions(options))
    return { provider: options.provider, execution: options.execution };
  return options.execution === undefined
    ? { provider: options.provider }
    : { provider: options.provider, execution: options.execution };
}
