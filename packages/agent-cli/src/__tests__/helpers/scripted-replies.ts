import { createScriptedProvider } from '@robota-sdk/agent-core/testing';

import type { IScriptedProvider } from '@robota-sdk/agent-core/testing';

/**
 * A model-step provider that answers every request with the same text. A CLI run asks the provider
 * more than once (the turn, then side requests such as a title), and the scripted provider refuses
 * a call beyond its script, so the reply is declared for as many calls as a run can make.
 */
export function scriptedReplies(text: string, calls = 8): IScriptedProvider {
  return createScriptedProvider(Array.from({ length: calls }, () => ({ text })));
}
