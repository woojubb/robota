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
