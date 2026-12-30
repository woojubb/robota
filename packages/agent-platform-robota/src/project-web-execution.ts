import { ExecutionError, type IExecutionContext } from '@robota-sdk/agent-platform';
import { permitsProjectWeb, type IProjectWebLimits } from './agent-profile.js';
import { AGENT_PROFILE_KIND, type IAgentRunRunRequest } from './agent-run.js';
import { sensitiveTopic } from './browser-search.js';
import { privateKindIn } from './contract/withheld-words.js';

type TGrant = NonNullable<IAgentRunRunRequest['projectWeb']>;

/** A queued run keeps its ceilings, but the owner can still revoke the selected tools. */
export async function checkProjectWeb(
  grant: TGrant,
  limits: IProjectWebLimits,
  context: IExecutionContext,
  signal: AbortSignal,
): Promise<void> {
  if (signal.aborted) throw new ExecutionError('cancelled', 'The run was cancelled');
  const current = await context.connection(grant.profile);
  if (signal.aborted) throw new ExecutionError('cancelled', 'The run was cancelled');
  if (
    current?.kind !== AGENT_PROFILE_KIND ||
    current.name !== grant.profile ||
    !permitsProjectWeb(current.config, grant, limits)
  )
    throw new ExecutionError('failed', 'The selected web tools are no longer enabled', {
      reason: 'agent.run/web-revoked',
      usage: { units: 0, detail: {}, status: 'reported' },
    });
}

// The general digit guard also matches compact calendar dates. Defer to the existing
// date/phone distinction, while checking the original text for credentials and withheld words.
function sensitivePhrase(text: string): boolean {
  return sensitiveTopic(
    text.replace(/\b(?:19|20)\d{6}\b/gu, (part) => (privateKindIn(part, []) ? part : 'date')),
  );
}

/**
 * The model selects a phrase from the current question. Send the user's spelling, so a tool result,
 * private instructions or earlier messages cannot inject their own text into an outbound query.
 */
export function projectQuery(input: string, query: string): string | undefined {
  if (!query) return;
  const question = input.normalize('NFKC').replace(/\s+/gu, ' ');
  // Check credential labels before dropping assignments. Removing 'password=' first would
  // authorize its value, including any later words of a quoted password.
  const words = question
    .replace(/ ?([@=]) ?/gu, '$1')
    .replace(/@[\p{L}\p{N}-]+(?: ?\. ?[\p{L}\p{N}-]+)+/gu, (host) => host.replaceAll(' ', ''))
    .split(' ');
  const labels = words.filter((word) => !/^https?:\/\//iu.test(word)).join(' ');
  if (
    sensitivePhrase(labels.replace(/[._-]/gu, ' ')) ||
    /\p{Default_Ignorable_Code_Point}/u.test(question) ||
    sensitivePhrase(query)
  )
    return;
  // Spaced addresses and assignments are now each a single field. Mask the complete field
  // so neither side can be selected and the model cannot join phrases across it.
  const visible = words.map((word) => (/[@=#\\/]/u.test(word) ? '' : word)).join(' ');
  if (privateKindIn(visible, [])) return;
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
