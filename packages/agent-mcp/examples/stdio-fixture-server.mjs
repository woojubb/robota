import { Server } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';

const mode = process.argv[2] ?? 'normal';
if (mode === 'early-exit') process.exit(7);

/** From here on the process outlives its input and a polite signal, and says so to the client. */
function refuseToEnd() {
  process.on('SIGTERM', () => {});
  setInterval(() => {}, 1000);
  const notification = { jsonrpc: '2.0', method: 'notifications/fixture-refuses-to-end' };
  process.stdout.write(`${JSON.stringify(notification)}\n`);
}

if (mode === 'stall') {
  refuseToEnd();
} else {
  const server = new Server(
    { name: 'stdio-fixture', version: '1.0.0' },
    { capabilities: { tools: {} } },
  );
  server.setRequestHandler('tools/list', async () => ({
    tools: [{ name: 'ping', inputSchema: { type: 'object', properties: {} } }],
  }));
  server.setRequestHandler('tools/call', async () => {
    if (mode === 'hang-call') {
      refuseToEnd();
      await new Promise(() => {});
    }
    return {
      content: [
        {
          type: 'text',
          text:
            mode === 'oversized-stdio'
              ? 'x'.repeat(9 * 1024 * 1024)
              : mode === 'spillable-stdio'
                ? `SPILLABLE-${'x'.repeat(100_000)}`
                : mode === 'client-info'
                  ? JSON.stringify(server.getClientVersion())
                  : mode === 'client-capabilities'
                    ? JSON.stringify(server.getClientCapabilities())
                    : mode === 'environment'
                      ? JSON.stringify({
                          selected: process.env.Path ?? null,
                          upper: process.env.PATH ?? null,
                          ambient: process.env.ROBOTA_UNSELECTED_TEST_ONLY ?? null,
                        })
                      : 'pong',
        },
      ],
    };
  });
  if (mode === 'stderr') {
    process.stderr.write('secret-');
    process.stderr.write('fixture\n');
    process.stderr.write('x'.repeat(80_000));
  }
  await server.connect(new StdioServerTransport());
}
