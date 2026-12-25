import { describe, expectTypeOf, it } from 'vitest';

import type {
  IAgentDriver,
  IExecutionResult,
  IInteractionChannel,
  IInteractiveSession,
  IInteractiveSessionStore,
  IResumableSessionSummary,
  IToolState,
  TPermissionResultValue,
} from '../index.js';

/**
 * The interaction-channel and interactive-session contract assertions, kept beside their
 * declarations.
 */
describe('session contract surface', () => {
  it('exports the interaction-channel contracts', () => {
    expectTypeOf<IInteractionChannel>().toHaveProperty('askUser');
    expectTypeOf<IAgentDriver>().toHaveProperty('send');
    expectTypeOf<IAgentDriver>().toHaveProperty('events');
    expectTypeOf<IAgentDriver>().toHaveProperty('queueUserAction');
  });

  it('exports the interactive-session contracts', () => {
    expectTypeOf<IInteractiveSession>().toHaveProperty('submit');
    expectTypeOf<IExecutionResult>().toHaveProperty('response');
    expectTypeOf<IToolState>().toHaveProperty('toolName');
    expectTypeOf<TPermissionResultValue>().not.toBeNever();
    expectTypeOf<IInteractiveSessionStore>().toHaveProperty('save');
    expectTypeOf<IInteractiveSessionStore>().not.toHaveProperty('getFilePath');
    expectTypeOf<IResumableSessionSummary>().toHaveProperty('messageCount');
  });
});
