import { ExecutionError, type IExecutionContext } from '@robota-sdk/agent-platform';
import { permitsProjectWeb } from './agent-profile.js';
import { AGENT_PROFILE_KIND, type IAgentRunRunRequest } from './agent-run.js';
import { sensitiveTopic } from './browser-search.js';
import { privateKindIn } from './contract/withheld-words.js';

type TGrant = NonNullable<IAgentRunRunRequest['projectWeb']>;

/** A queued run keeps its ceilings, but the owner can still revoke the selected tools. */
export async function checkProjectWeb(
  grant: TGrant,
  context: IExecutionContext,
  signal: AbortSignal,
): Promise<void> {
  if (signal.aborted) throw new ExecutionError('cancelled', 'The run was cancelled');
  const current = await context.connection(grant.profile);
  if (signal.aborted) throw new ExecutionError('cancelled', 'The run was cancelled');
  if (
    current?.kind !== AGENT_PROFILE_KIND ||
    current.name !== grant.profile ||
    !permitsProjectWeb(current.config, grant)
  )
    throw new ExecutionError('failed', 'The selected web tools are no longer enabled', {
      reason: 'agent.run/web-revoked',
      usage: { units: 0, detail: {}, status: 'reported' },
    });
}

/**
 * The model selects a phrase from the current question. Send the user's spelling, so a tool result,
 * private instructions or earlier messages cannot inject their own text into an outbound query.
 */
export function projectQuery(input: string, query: string): string | undefined {
  if (!query) return;
  const question = input.normalize('NFKC').replace(/\s+/gu, ' ');
  // A word from a private link or email is not a public topic just because it appears in the input.
  const visible = question
    .split(' ')
    .map((word) => (/[@=#\\/]/u.test(word) ? '' : word))
    .join(' ');
  if (
    sensitiveTopic(visible.replace(/[_-]/gu, ' ')) ||
    privateKindIn(visible, []) ||
    /\p{Default_Ignorable_Code_Point}/u.test(visible) ||
    sensitiveTopic(query)
  )
    return;
  const folded = visible.toLowerCase();
  const target = query.toLowerCase();
  for (let at = folded.indexOf(target); at !== -1; at = folded.indexOf(target, at + 1)) {
    const end = at + query.length;
    if (
      /[\p{L}\p{N}_-]$/u.test(visible.slice(0, at)) ||
      /^[\p{L}\p{N}_-]/u.test(visible.slice(end))
    )
      continue;
    const selected = visible.slice(at, end);
    if (selected.toLowerCase() === target) return selected;
  }
  return undefined;
}
