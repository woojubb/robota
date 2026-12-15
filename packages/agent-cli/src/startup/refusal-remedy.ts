/**
 * What the person can do about a capability or continuation refusal, as one sentence after the
 * error's own.
 *
 * Keyed on the error's `code` and its fields, never on a provider's type or on message text, so a
 * new provider needs nothing here. An error that is not one of these refusals gets no remedy.
 */

interface IRefusalFields {
  readonly code: string;
  readonly capability?: unknown;
  readonly use?: unknown;
  readonly reason?: unknown;
}

function refusalFields(error: unknown): IRefusalFields | undefined {
  if (!(error instanceof Error)) return undefined;
  const { code } = error as { code?: unknown };
  return typeof code === 'string' ? { ...(error as object), code } : undefined;
}

const CAPABILITY_NEEDS: Readonly<Record<string, string>> = {
  modelRequests: 'answers separate model requests',
  requestOptions: 'accepts request options',
  replyStreaming: 'streams replies',
  compaction: 'can compact its history',
  parkedApprovals: 'can park a turn on an approval',
};

function capabilityRemedy(fields: IRefusalFields, cliName: string): string | undefined {
  const { capability } = fields;
  if (typeof capability !== 'string') return undefined;
  if (capability === 'reconfiguration')
    return `Start a new session with \`${cliName} --provider <profile>\` to use another provider or model.`;
  const needs = CAPABILITY_NEEDS[capability];
  if (needs === undefined) return undefined;
  const request = typeof fields.use === 'string' ? 'that request' : 'the request';
  return `Remove ${request}, or choose a provider that ${needs} with \`${cliName} --provider <profile>\`.`;
}

/** The one-sentence remedy for a refusal, or `undefined` when the error is not one this knows. */
export function refusalRemedy(error: unknown, cliName: string): string | undefined {
  const fields = refusalFields(error);
  if (fields === undefined) return undefined;
  switch (fields.code) {
    case 'EXECUTION_CAPABILITY_UNAVAILABLE':
      return capabilityRemedy(fields, cliName);
    case 'EXECUTION_RECOVERY_REQUIRED':
      return `Check what the unfinished execution left behind, then run /abandon-execution in the session to continue, or start fresh with \`${cliName}\`.`;
    case 'EXECUTION_RECOVERY_CONFLICT':
      return `The saved conversation no longer matches what the provider holds; start a new session with \`${cliName}\`.`;
    case 'EXECUTION_RECOVERY_INVALID':
      return `The saved execution record cannot be trusted; start a new session with \`${cliName}\` instead of resuming it.`;
    case 'MANAGED_TURN_REFUSED':
      return fields.reason === 'connection-ended'
        ? `The connection ended before a reply; send the prompt again, or start a new session with \`${cliName}\`.`
        : `The provider refused the turn; check its status, or choose another with \`${cliName} --provider <profile>\`.`;
    default:
      return undefined;
  }
}

/** The error's own sentence, followed by its remedy when it has one. */
export function describeRefusal(error: unknown, cliName: string): string {
  const message = error instanceof Error ? error.message : String(error);
  const remedy = refusalRemedy(error, cliName);
  if (remedy === undefined) return message;
  // An error sentence may end without a full stop; the remedy is always a sentence of its own.
  return `${/[.!?]$/u.test(message) ? message : `${message}.`} ${remedy}`;
}
