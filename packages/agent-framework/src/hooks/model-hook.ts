import { decodeHookVerdict } from '@robota-sdk/agent-core';

import type { IHookInput, THookOutcome } from '@robota-sdk/agent-core';

/** Extract JSON from a string, handling markdown code blocks. */
function extractJson(raw: string): string {
  const codeBlockMatch = /```(?:json)?\s*\n?([\s\S]*?)\n?\s*```/.exec(raw);
  if (codeBlockMatch) {
    return codeBlockMatch[1].trim();
  }
  return raw.trim();
}

/** Model hooks accept fenced JSON. The HTTP hook's response stays strict JSON. */
export async function runModelHook(
  source: 'agent' | 'prompt',
  input: IHookInput,
  prefix: string,
  complete: (prompt: string) => Promise<string>,
): Promise<THookOutcome> {
  try {
    const prompt = `${prefix}\n${JSON.stringify(input)}\n\nRespond with JSON: { "ok": boolean, "reason"?: string }`;
    const response = await complete(prompt);
    return decodeHookVerdict(extractJson(response), source, input.hook_event_name);
  } catch (err: unknown) {
    return {
      outcome: 'error',
      source,
      kind: 'transport-failure',
      reason: err instanceof Error ? err.message : String(err),
    };
  }
}
