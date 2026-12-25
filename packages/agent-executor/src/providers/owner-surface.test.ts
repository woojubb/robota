/**
 * `agent-core`'s provider helpers have one exporter, and it is not this package.
 *
 * A `grep` would pass the moment someone re-added the export with different whitespace, and a runtime
 * `expect(mod.normalizeProviderConfig).toBeUndefined()` would pass against a package that failed to
 * build at all. These are TYPE-level assertions: if either name returns to this package's surface the
 * assignment stops compiling, so `tsgo --noEmit` fails before any test runs.
 *
 * A second exporter would let one package import `createProviderFromConfig` from here while another
 * imports the same function from `agent-core`, both compiling, with nothing able to notice.
 */
import { describe, expect, it } from 'vitest';

// The RUNTIME surface, read as values. The type assertions below are compile-time only, and vitest
// does not typecheck — so on their own their `expect` body is a tautology over five literal `true`s
// that passes against the very code this file exists to forbid. This import is what makes the test
// go red when a helper is re-exported. Every LEVEL of the re-export chain, not just the package
// surface: `provider-factory.ts`, `providers/index.ts` and `src/index.ts`. A re-export in one of
// the inner two need not reach the outermost surface, so a test that reads only that one would stay
// green.
import * as FactoryModule from './provider-factory.js';
import * as ProvidersBarrel from './index.js';
import * as ExecutorSurface from '../index.js';

import type * as Core from '@robota-sdk/agent-core';
// The package's OWN entry source, not '@robota-sdk/agent-executor'. Importing by package name
// resolves through `dist/`, so the assertion would describe the last build rather than this source,
// and a re-export added since that build would typecheck.
import type * as Executor from '../index.js';

// Absent from the executor.
const normalizeIsNotExecutors: 'normalizeProviderConfig' extends keyof typeof Executor
  ? false
  : true = true;
const createFromConfigIsNotExecutors: 'createProviderFromConfig' extends keyof typeof Executor
  ? false
  : true = true;

// THE POSITIVE CONTROL. Present on the owner — without these, the two assertions above would hold
// just as well in a workspace where both functions had been deleted outright, which is a different
// and worse outcome than the one being asserted.
const normalizeIsCores: 'normalizeProviderConfig' extends keyof typeof Core ? true : false = true;
const createFromConfigIsCores: 'createProviderFromConfig' extends keyof typeof Core ? true : false =
  true;

// This package's OWN provider helper stays: it depends on the executor-owned
// `ISerializableProviderProfile` and is not a re-export of anything.
const profileHelperStays: 'resolveProfileApiKey' extends keyof typeof Executor ? true : false =
  true;

describe('one owner for the core provider helpers', () => {
  it('provider-factory.ts does not re-export agent-core provider helpers', () => {
    const surface = Object.keys(FactoryModule);
    expect(surface).not.toContain('normalizeProviderConfig');
    expect(surface).not.toContain('createProviderFromConfig');
  });

  it('providers/index.ts does not re-export agent-core provider helpers', () => {
    const surface = Object.keys(ProvidersBarrel);
    expect(surface).not.toContain('normalizeProviderConfig');
    expect(surface).not.toContain('createProviderFromConfig');
  });

  it('src/index.ts does not re-export agent-core provider helpers', () => {
    const surface = Object.keys(ExecutorSurface);
    expect(surface).not.toContain('normalizeProviderConfig');
    expect(surface).not.toContain('createProviderFromConfig');
  });

  it("still exports this package's own profile helpers", () => {
    // The positive control for the case above: without it, both assertions would hold against a
    // package whose entry file failed to export anything at all.
    const surface = Object.keys(ExecutorSurface);
    expect(surface).toContain('resolveProfileApiKey');
    expect(surface).toContain('createProviderFromProfile');
  });

  it('holds the surface assertions at compile time', () => {
    expect([
      normalizeIsNotExecutors,
      createFromConfigIsNotExecutors,
      normalizeIsCores,
      createFromConfigIsCores,
      profileHelperStays,
    ]).toEqual([true, true, true, true, true]);
  });
});
