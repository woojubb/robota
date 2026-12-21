/** A local companion is paired, but no external service is connected until a tool read succeeds. */
export interface ICompanionView {
  id: string;
  name: string;
  pairedAt: string;
  lastSeenAt?: string;
}

export interface ICompanionPairCode {
  code: string;
  expiresAt: string;
}

/** Only public tool metadata is shared with Desk; the process configuration stays on the computer. */
export interface ICompanionTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  readOnly: true;
}

export interface ICompanionServiceView {
  id: string;
  alias: string;
  displayName: string;
  companionId: string;
  companionName: string;
  /** Last authenticated companion request, which does not prove it is still running. */
  companionLastSeenAt?: string;
  manifestDigest: string;
  state: 'discovered' | 'responded';
  tools: ICompanionTool[];
  enabledTools: string[];
  checkedAt: string;
  lastUsedAt?: string;
}

/** Claiming this job marks its one execution attempt before it leaves the person's object. */
export interface ICompanionJob {
  id: string;
  service: string;
  manifestDigest: string;
  tool: string;
  arguments: Record<string, unknown>;
  attemptId: string;
  expiresAt: string;
}
