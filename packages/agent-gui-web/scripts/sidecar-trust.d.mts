export interface ISidecarTrustStatus {
  readonly state: string;
  readonly workspace: string;
  /** `workspace` as a person is to read it; no path to open. */
  readonly folder: string;
  readonly askable: boolean;
  readonly loads?: readonly string[];
}
export function shouldAskToTrust(
  status: ISidecarTrustStatus | undefined,
  interactive: boolean,
): boolean;
export function trustQuestionLines(status: ISidecarTrustStatus, cliName: string, limit?: number): string[];
export function sidecarTrustDecision(answer: string): 'trust' | 'restricted' | 'quit';
