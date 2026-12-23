/**
 * `formatEffortResolution` used to print the internal-field dump
 * `Model effort: requested=…, effective=…, source=…, disposition=…` for headless `/goal` output. It
 * now uses the same plain wording `/effort` itself already uses (`EFFORT_LEVEL_LABELS`), so a person
 * reading headless output and a person reading `/effort`'s reply see the same words for the same
 * outcome.
 */
import {
  AuthenticationError,
  ConfigurationError,
  ExecutionJournalError,
  ExecutionRefusedError,
  ManagedTurnRefusedError,
  ProviderError,
  SameToolInputLoopError,
  ToolExecutionError,
} from '@robota-sdk/agent-core';
import { describe, expect, it } from 'vitest';

import { ForkExecutionUnavailableError } from '../../../commands/fork-execution-unavailable-error.js';
import { formatEffortResolution, resolveErrorCode } from '../headless-output.js';

import type { IModelEffortResolution } from '@robota-sdk/agent-core';

function resolution(overrides: Partial<IModelEffortResolution>): IModelEffortResolution {
  return {
    selection: 'high',
    effective: 'high',
    disposition: 'exact',
    fingerprint: 'test',
    ...overrides,
  };
}

describe('formatEffortResolution', () => {
  it('reports the plain label, not the internal field dump', () => {
    const text = formatEffortResolution(resolution({ selection: 'high', disposition: 'exact' }));

    expect(text).toBe('Effort: High');
    expect(text).not.toContain('requested=');
    expect(text).not.toContain('effective=');
    expect(text).not.toContain('disposition=');
  });

  it('uses the full plain word for xhigh, not the internal id', () => {
    const text = formatEffortResolution(
      resolution({ selection: 'xhigh', effective: 'xhigh', disposition: 'exact' }),
    );

    expect(text).toBe('Effort: Extra high');
  });

  it('reports the same plain not-applied sentence /effort uses, for a model with no matching control', () => {
    const text = formatEffortResolution(
      resolution({ selection: 'low', effective: null, disposition: 'not-applied' }),
    );

    expect(text).toBe("This model doesn't support effort levels, so it will use its default.");
  });

  it("reports Auto's own label when the requested selection was auto", () => {
    const text = formatEffortResolution(
      resolution({ selection: 'auto', effective: 'high', disposition: 'model-default' }),
    );

    expect(text).toBe('Effort: Auto');
  });
});

describe('resolveErrorCode', () => {
  const setup = new ConfigurationError('no credential');

  it.each<[string, Error]>([
    ['a refused key', new AuthenticationError('invalid api key', 'x')],
    ['a managed turn the provider refused', new ManagedTurnRefusedError('x', 'connection-ended')],
    ['an error of no known type', new Error('No provider: the API key for this tool is missing')],
  ])('is api_error for %s', (_name, error) => {
    expect(resolveErrorCode(error)).toBe('api_error');
  });

  it.each<[string, Error]>([
    ['the setup', setup],
    [
      'a provider refusal the setup caused',
      Object.assign(new ProviderError('x', 'x'), { cause: setup }),
    ],
    ['a provider error that wraps it', new ProviderError('chat failed', 'x', setup)],
    ['an error of no known type it caused', new Error('Session did not start', { cause: setup })],
  ])('is config_error for %s', (_name, error) => {
    expect(resolveErrorCode(error)).toBe('config_error');
  });

  it.each<[string, Error]>([
    ['a failed tool', new ToolExecutionError('the provider API key is missing', 'Deploy', setup)],
    ['a tool loop', new SameToolInputLoopError('Read', 4, 3)],
    ['a skill with nothing to fork into', new ForkExecutionUnavailableError()],
    [
      'a refused execution',
      new ExecutionRefusedError({ code: 'BUDGET', message: 'No budget left' }),
    ],
    [
      'a journal that cannot be written',
      new ExecutionJournalError(
        { kind: 'model-request', recordId: 'r1' } as ConstructorParameters<
          typeof ExecutionJournalError
        >[0],
        new Error('disk full'),
      ),
    ],
  ])('is tool_error for %s', (_name, error) => {
    expect(resolveErrorCode(error)).toBe('tool_error');
  });

  it('ends on an error that is its own cause', () => {
    const error = new Error('loop');
    error.cause = error;
    expect(resolveErrorCode(error)).toBe('api_error');
  });
});
