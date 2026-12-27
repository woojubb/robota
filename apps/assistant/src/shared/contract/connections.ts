/** A remote service this person has discovered and explicitly allowed Desk to offer. */
export interface IConnectionView {
  id: string;
  name: string;
  url: string;
  server: string;
  method: 'mcp' | 'github-issues';
  authentication: 'none' | 'token' | 'oauth';
  issuer?: string;
  scope?: string;
  needsSignIn?: boolean;
  /** Discovery read the protocol catalog; responded means an approved tool returned success. */
  state: 'discovered' | 'responded';
  tools: {
    name: string;
    description: string;
    /** Self-reported only. Even a read requires the person's explicit approval. */
    readOnly?: boolean;
    inputSchema?: Record<string, unknown>;
  }[];
  enabledTools: string[];
  checkedAt: string;
  lastUsedAt?: string;
}
