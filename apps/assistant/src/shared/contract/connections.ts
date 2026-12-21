/** A remote service this person has discovered and explicitly allowed Desk to offer. */
export interface IConnectionView {
  id: string;
  name: string;
  url: string;
  server: string;
  method: 'mcp';
  authentication: 'none';
  /** Discovery read the protocol catalog; responded means an approved tool returned success. */
  state: 'discovered' | 'responded';
  tools: { name: string; description: string }[];
  enabledTools: string[];
  checkedAt: string;
  lastUsedAt?: string;
}
