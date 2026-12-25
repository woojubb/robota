import { createTestProductRuntime } from '../../__tests__/helpers/product-runtime.js';
/**
 * The org policy reaches a served session through the serve projection.
 *
 * The type system does not object when a projection drops it: the field is optional, and a consumer
 * reads its absence as "no policy configured", so the enforcement behind it goes unreachable in
 * silence.
 *
 * This sits at the PROJECTION rather than over a shared helper, for the reason written above
 * `buildServeSessionOptions` in the file it tests: one shell can drop a field the others forward,
 * and a test of a helper is green in that state. Print mode and the terminal UI have a test of
 * their own for the same reason.
 */

import { describe, expect, it } from 'vitest';

import { buildServeSessionOptions } from '../serve-mode.js';
import { createTestFrameworkHost } from '@robota-sdk/agent-framework/testing';

import type { IOrgPolicy } from '@robota-sdk/agent-framework';

const testHost = createTestFrameworkHost();

const POLICY: IOrgPolicy = {
  blockedCommands: ['clear'],
  allowedProviders: ['anthropic'],
  adminContact: 'ops@example.com',
};

function makeArgs(): never {
  return {
    permissionMode: undefined,
    maxTurns: undefined,
    noSessionPersistence: true,
    forkSession: undefined,
    sessionName: undefined,
  } as never;
}

describe('the serve projection carries the org policy', () => {
  it('forwards a supplied policy into the session options', () => {
    const options = buildServeSessionOptions({ providerOptions: { provider: {} as never }, host: testHost,productRuntime: createTestProductRuntime(),
      cwd: '/work',
      args: makeArgs(),
      preset: {},
      orgPolicy: POLICY,
    } as never) as { orgPolicy?: IOrgPolicy };

    expect(options.orgPolicy).toEqual(POLICY);
  });

  it('carries no policy when none was supplied, rather than inventing one', () => {
    // The absence case has to stay distinguishable: a projection that always attaches a policy
    // object would satisfy the case above and change behaviour for every user without one.
    const options = buildServeSessionOptions({ providerOptions: { provider: {} as never }, host: testHost,productRuntime: createTestProductRuntime(),
      cwd: '/work',
      args: makeArgs(),
      preset: {},
    } as never) as { orgPolicy?: IOrgPolicy };

    expect(options.orgPolicy).toBeUndefined();
  });
});

describe('serve preset capability projection', () => {
  it('forwards a structured response format into the runtime session', () => {
    const responseFormat = { type: 'json_object' as const };
    const options = buildServeSessionOptions({ providerOptions: { provider: {} as never }, host: testHost,productRuntime: createTestProductRuntime(),
      cwd: '/work',
      args: makeArgs(),
      preset: { responseFormat },
    } as never) as { responseFormat?: unknown };

    expect(options.responseFormat).toBe(responseFormat);
  });
});

describe('serve skill discovery projection', () => {
  it('forwards host-selected contribution sources and root descriptors unchanged', () => {
    const contributionSources: never[] = [];
    const skillRoots = [{ root: 'custom/skills', kind: 'skills' as const }];
    const options = buildServeSessionOptions({ providerOptions: { provider: {} as never }, host: testHost,productRuntime: createTestProductRuntime(),
      cwd: '/work',
      args: makeArgs(),
      preset: {},
      contributionSources,
      skillRoots,
    } as never);

    if (!('contributionSources' in options) || !('skillRoots' in options)) {
      throw new Error('Serve standard session options must preserve host skill discovery settings.');
    }
    expect(options.contributionSources).toBe(contributionSources);
    expect(options.skillRoots).toBe(skillRoots);
  });
});
