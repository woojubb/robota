/**
 * A refusal reaches the person with a remedy keyed on its code and fields; anything else is left as it is.
 */
import { describe, expect, it } from 'vitest';

import {
  ExecutionCapabilityError,
  ExecutionRecoveryError,
  ManagedTurnRefusedError,
} from '@robota-sdk/agent-core';

import { describeRefusal, refusalRemedy } from '../refusal-remedy.js';

describe('refusalRemedy', () => {
  it.each([
    ['modelRequests', 'answers separate model requests'],
    ['requestOptions', 'accepts request options'],
    ['compaction', 'can compact its history'],
    ['replyStreaming', 'streams replies'],
    ['parkedApprovals', 'can park a turn on an approval'],
  ] as const)(
    'a missing %s names removing the request or choosing another provider',
    (capability, needs) => {
      const remedy = refusalRemedy(
        new ExecutionCapabilityError('any-provider', capability, 'effort high (--effort)'),
        'robota',
      );
      expect(remedy).toContain('Remove that request');
      expect(remedy).toContain(needs);
      expect(remedy).toContain('`robota --provider <profile>`');
    },
  );

  it('missing reconfiguration says to start a new session with the CLI name', () => {
    const remedy = refusalRemedy(
      new ExecutionCapabilityError('p', 'reconfiguration', 'a model switch'),
      'cedar',
    );
    expect(remedy).toBe(
      'Start a new session with `cedar --provider <profile>` to use another provider or model.',
    );
  });

  it('does not look at the provider name', () => {
    const a = refusalRemedy(new ExecutionCapabilityError('alpha', 'requestOptions', 'x'), 'r');
    const b = refusalRemedy(new ExecutionCapabilityError('beta', 'requestOptions', 'x'), 'r');
    expect(a).toBe(b);
  });

  it.each([
    ['EXECUTION_RECOVERY_REQUIRED', '/abandon-execution'],
    ['EXECUTION_RECOVERY_CONFLICT', 'start a new session with `robota`'],
    ['EXECUTION_RECOVERY_INVALID', 'instead of resuming it'],
  ] as const)('%s names what to run', (code, expected) => {
    expect(refusalRemedy(new ExecutionRecoveryError(code, 'refused'), 'robota')).toContain(
      expected,
    );
  });

  it('a turn refused when the connection ended says to send it again; a provider refusal points elsewhere', () => {
    expect(refusalRemedy(new ManagedTurnRefusedError('p', 'connection-ended'), 'robota')).toContain(
      'send the prompt again',
    );
    expect(refusalRemedy(new ManagedTurnRefusedError('p', 'provider'), 'robota')).toContain(
      '`robota --provider <profile>`',
    );
  });

  it('gives an unknown error, a plain error and a non-error no remedy', () => {
    expect(refusalRemedy(new Error('boom'), 'robota')).toBeUndefined();
    expect(
      refusalRemedy(Object.assign(new Error('x'), { code: 'ENOENT' }), 'robota'),
    ).toBeUndefined();
    expect(refusalRemedy('text', 'robota')).toBeUndefined();
  });
});

describe('describeRefusal', () => {
  it('follows the error sentence with the remedy, closing the sentence first', () => {
    const error = new ExecutionCapabilityError('p', 'requestOptions', 'effort high (--effort)');
    expect(error.message.endsWith('.')).toBe(false);
    expect(describeRefusal(error, 'robota')).toBe(
      `${error.message}. ${refusalRemedy(error, 'robota')}`,
    );
  });

  it('leaves an unknown error as its own message', () => {
    expect(describeRefusal(new Error('boom'), 'robota')).toBe('boom');
    expect(describeRefusal('text', 'robota')).toBe('text');
  });
});
