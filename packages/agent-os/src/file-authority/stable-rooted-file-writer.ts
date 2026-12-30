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

class StableRootedFileWriter extends StableRootedAuthority implements INamedStableRootedFileWriter {
  constructor(
    private readonly rootDirectory: string,
    hooks: IFileAuthorityTestHooks,
  ) {
    super(rootDirectory, hooks);
  }

  assertSameReader(approved: IStableRootedFileReader): void {
    const backend = this.requireBackend('compare-roots');
    assertStableReaderMatchesBackend(approved, backend);
  }

  assertNamedRoot(): void {
    const backend = this.requireBackend('inspect-root');
    if (backend.assertNamedRoot === undefined)
      throw authorityError('UNSUPPORTED_BACKEND', 'inspect-root');
    backend.assertNamedRoot(this.rootDirectory);
  }

  writeUtf8WhileNamed(relativeSegments: readonly string[], content: string): void {
    const backend = this.requireBackend('write');
    validateRelativeSegments(relativeSegments);
    if (typeof content !== 'string') throw authorityError('INVALID_PATH', 'validate-content');
    this.assertNamedRoot();
    backend.writeUtf8(relativeSegments, content, {
      ...this.hooks,
      afterPreCommitValidated: () => {
        this.assertNamedRoot();
        this.hooks.afterPreCommitValidated?.();
        this.assertNamedRoot();
      },
      afterCommit: () => {
        this.hooks.afterCommit?.();
        this.assertNamedRoot();
      },
    });
  }

  writeUtf8(relativeSegments: readonly string[], content: string): void {
    const backend = this.requireBackend('write');
    validateRelativeSegments(relativeSegments);
    if (typeof content !== 'string') throw authorityError('INVALID_PATH', 'validate-content');
    try {
      backend.writeUtf8(relativeSegments, content, this.hooks);
    } catch (error) {
      if (error instanceof StableFileAuthorityError) throw error;
      throw authorityError('HOST_IO', 'write');
    }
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
