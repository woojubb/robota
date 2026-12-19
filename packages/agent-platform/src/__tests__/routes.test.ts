import { describe, expect, it } from 'vitest';

import { ROUTES, matchRoute, pathFor } from '../contracts/index.js';

describe('route table', () => {
  it('builds and matches the same path', () => {
    const path = pathFor(ROUTES.keyRevoke, { projectId: 'p_abc', keyId: 'k_def' });
    expect(path).toBe('/v1/projects/p_abc/keys/k_def');
    expect(matchRoute(ROUTES.keyRevoke, 'DELETE', path)).toEqual({
      projectId: 'p_abc',
      keyId: 'k_def',
    });
  });

  it('names an end user in the path, and takes a project key for it', () => {
    const path = pathFor(ROUTES.endUserUsage, { endUserId: 'u_1' });
    expect(path).toBe('/v1/end-users/u_1/usage');
    expect(matchRoute(ROUTES.endUserUsage, 'GET', path)).toEqual({ endUserId: 'u_1' });
    expect(matchRoute(ROUTES.endUserRunsDelete, 'DELETE', '/v1/end-users/u_1/runs')).toEqual({
      endUserId: 'u_1',
    });
    for (const route of [ROUTES.endUserUsage, ROUTES.endUserRunsDelete, ROUTES.runDelete])
      expect(route.auth).toBe('project');
  });

  it('does not match another method, depth or empty parameter', () => {
    expect(matchRoute(ROUTES.runGet, 'POST', '/v1/runs/run-12345678')).toBeUndefined();
    expect(matchRoute(ROUTES.runGet, 'GET', '/v1/runs/run-12345678/cancel')).toBeUndefined();
    expect(matchRoute(ROUTES.runGet, 'GET', '/v1/runs/')).toBeUndefined();
  });

  it('treats a malformed escape as no match instead of failing', () => {
    expect(matchRoute(ROUTES.runGet, 'GET', '/v1/runs/%zz')).toBeUndefined();
  });

  it('declares who may call every route', () => {
    for (const route of Object.values(ROUTES))
      expect(['none', 'operator', 'account', 'project']).toContain(route.auth);
    expect(ROUTES.runPut.auth).toBe('project');
    expect(ROUTES.projectCreate.auth).toBe('account');
    expect(ROUTES.projectSetLimits.auth).toBe('operator');
    expect(ROUTES.accountSetRole.auth).toBe('operator');
  });
});
