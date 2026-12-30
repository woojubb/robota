import { authorityError, StableFileAuthorityError } from './contracts.js';
import { createHostBackend } from './host-factory.js';
import { validateRootDirectory } from './input-validation.js';

import type { IFileAuthorityTestHooks, IStableFileHostBackend } from './host-backend.js';

const finalizer = new FinalizationRegistry<IStableFileHostBackend>((backend) => {
  backend.close();
});

/** One owner for a retained root handle, including explicit and fallback disposal. */
export abstract class StableRootedAuthority {
  #backend: IStableFileHostBackend | undefined;
  readonly #finalizerToken = {};

  constructor(
    rootDirectory: string,
    protected readonly hooks: IFileAuthorityTestHooks,
  ) {
    this.#backend = createHostBackend(validateRootDirectory(rootDirectory), hooks);
    finalizer.register(this, this.#backend, this.#finalizerToken);
  }

  protected requireBackend(operation: string): IStableFileHostBackend {
    if (this.#backend === undefined) throw authorityError('AUTHORITY_CLOSED', operation);
    return this.#backend;
  }

  close(): void {
    const backend = this.#backend;
    if (backend === undefined) return;
    this.#backend = undefined;
    finalizer.unregister(this.#finalizerToken);
    try {
      backend.close();
    } catch (error) {
      if (error instanceof StableFileAuthorityError) throw error;
      throw authorityError('HOST_IO', 'close');
    }
  }

  [Symbol.dispose](): void {
    this.close();
  }
}
