import type { ICommandSessionIdentity } from '@robota-sdk/agent-framework';
import type { ICommandResult } from '@robota-sdk/agent-interface/command';

/**
 * The refusal for a change of provider or model the session's provider cannot take, or `undefined`
 * when it can. Commands ask before they persist, so a refused change leaves settings as they were
 * and the conversation goes on.
 */
export function reconfigurationRefusal(
  session: ICommandSessionIdentity,
  change: string,
): ICommandResult | undefined {
  if (session.getExecutionCapabilities().reconfiguration) return undefined;
  return {
    success: false,
    message: `Could not ${change}: this session's provider does not offer reconfiguration. The conversation continues unchanged; start a new session to use another provider or model.`,
  };
}
