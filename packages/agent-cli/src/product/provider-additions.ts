import type { TProviderDefinition } from '@robota-sdk/agent-core';
import type { TConfigEnvironment } from '@robota-sdk/product-config';
import type { TProductConnectionDirectory } from './session-stores.js';

/** What the product hands an entry's definition factory. */
export interface IProductDefinitionInputs {
  readonly environment: TConfigEnvironment;
  /** The private directory of one managed connection and the product state root; present only for a plain, persisted run. */
  readonly connectionDirectory?: TProductConnectionDirectory;
}

/** What an entry adds to the product's own provider set. */
export interface IProviderAdditions {
  /** Definitions the entry adds; the product's own set stays the product's and is not marked caller-supplied. */
  readonly definitions: (inputs: IProductDefinitionInputs) => readonly TProviderDefinition[];
  /** Help for a direct program the executable itself handles before starting a session. */
  readonly directSessionHelp?: string;
  /** Environment variables those definitions are composed from; every child and restart environment carries them. */
  readonly childEnvironment?: readonly string[];
}
