/** One remote tool call waiting for the person before its server may receive the arguments. */
export interface IMcpApprovalView {
  id: string;
  service: string;
  server: string;
  url: string;
  tool: string;
  arguments: Record<string, unknown>;
  state: 'waiting' | 'approved' | 'declined' | 'expired';
  createdAt: string;
  expiresAt: string;
  decidedAt?: string;
  /** A paired computer runs this read; the address field is a local method label. */
  method?: 'companion';
}
