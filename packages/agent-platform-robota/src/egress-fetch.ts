import type { IMCPHttpEgress } from '@robota-sdk/agent-mcp';

/**
 * A `fetch` through an MCP egress, for sign-in and token calls from a host whose network has private
 * addresses: the destination is judged first, and the whole answer is read before the carrier closes.
 */
export function egressFetch(egress: () => IMCPHttpEgress): typeof fetch {
  return async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    const network = egress();
    const refusal = await network.admit(new URL(url));
    if (refusal) throw new Error('This address is not one this platform may reach');
    const carrier = network.open(url);
    try {
      const response = await carrier.fetch(url, init);
      const body = await response.arrayBuffer();
      return new Response(body, { status: response.status, headers: response.headers });
    } finally {
      await carrier.close();
    }
  };
}
