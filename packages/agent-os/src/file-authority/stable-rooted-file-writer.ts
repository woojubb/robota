import {
  authorityError,
  StableFileAuthorityError,
  type INamedStableRootedFileWriter,
  type IStableRootedFileReader,
} from './contracts.js';
import { StableRootedAuthority } from './stable-rooted-authority.js';
import { assertStableReaderMatchesBackend } from './stable-rooted-file-reader.js';
import { validateRelativeSegments } from './input-validation.js';

import type { IFileAuthorityTestHooks } from './host-backend.js';

class StableRootedFileWriter implements INamedStableRootedFileWriter {
  readonly #authority: StableRootedAuthority;

  constructor(
    rootDirectory: string,
    hooks: IFileAuthorityTestHooks,
  ) {
    this.#authority = new StableRootedAuthority(rootDirectory, hooks);
  }

  assertSameReader(approved: IStableRootedFileReader): void {
    const backend = this.#authority.requireBackend('compare-roots');
    assertStableReaderMatchesBackend(approved, backend);
  }

  assertNamedRoot(): void {
    const backend = this.#authority.requireBackend('inspect-root');
    if (backend.assertNamedRoot === undefined)
      throw authorityError('UNSUPPORTED_BACKEND', 'inspect-root');
    backend.assertNamedRoot(this.#authority.rootDirectory);
  }

  writeUtf8WhileNamed(relativeSegments: readonly string[], content: string): void {
    const backend = this.#authority.requireBackend('write');
    validateRelativeSegments(relativeSegments);
    if (typeof content !== 'string') throw authorityError('INVALID_PATH', 'validate-content');
    this.assertNamedRoot();
    backend.writeUtf8(relativeSegments, content, {
      ...this.#authority.hooks,
      afterPreCommitValidated: () => {
        this.assertNamedRoot();
        this.#authority.hooks.afterPreCommitValidated?.();
        this.assertNamedRoot();
      },
      afterCommit: () => {
        this.#authority.hooks.afterCommit?.();
        this.assertNamedRoot();
      },
    });
  }

  writeUtf8(relativeSegments: readonly string[], content: string): void {
    const backend = this.#authority.requireBackend('write');
    validateRelativeSegments(relativeSegments);
    if (typeof content !== 'string') throw authorityError('INVALID_PATH', 'validate-content');
    try {
      backend.writeUtf8(relativeSegments, content, this.#authority.hooks);
    } catch (error) {
      if (error instanceof StableFileAuthorityError) throw error;
      throw authorityError('HOST_IO', 'write');
    }
  }

  close(): void {
    this.#authority.close();
  }

  [Symbol.dispose](): void {
    this.close();
  }
}

/** Create a stable, opaque write authority rooted at the currently opened directory identity. */
export function createStableRootedFileWriter(rootDirectory: string): INamedStableRootedFileWriter {
  return new StableRootedFileWriter(rootDirectory, {});
}

/** Refuse unless a held writer and an approved reader retain the same root object. */
export function assertSameStableRootedWriter(
  approved: IStableRootedFileReader,
  operation: INamedStableRootedFileWriter,
): void {
  if (!(operation instanceof StableRootedFileWriter)) {
    throw authorityError('INVALID_PATH', 'compare-roots');
  }
  operation.assertSameReader(approved);
}

/** Internal-only deterministic seams used by native replacement tests. */
export function createStableRootedFileWriterForTest(
  rootDirectory: string,
  hooks: IFileAuthorityTestHooks,
): INamedStableRootedFileWriter {
  return new StableRootedFileWriter(rootDirectory, hooks);
}
