import { appendFileSync } from 'node:fs';
import { Server } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';

const server = new Server(
  { name: 'desk-read-fixture', version: '1.0.0' },
  { capabilities: { tools: {} } },
);
server.setRequestHandler('tools/list', async () => ({
  tools: [
    {
      name: 'read_note',
      description: 'Read the fixture note.',
      inputSchema: { type: 'object', properties: { topic: { type: 'string' } } },
      annotations: { readOnlyHint: true, destructiveHint: false },
    },
    {
      name: 'write_note',
      description: 'Change the fixture note.',
      inputSchema: { type: 'object', properties: {} },
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
  ],
}));
server.setRequestHandler('tools/call', async (request) => {
  if (process.env.DESK_FIXTURE_MARKER)
    appendFileSync(process.env.DESK_FIXTURE_MARKER, `${request.params.name}\n`);
  return { content: [{ type: 'text', text: `note:${request.params.arguments?.topic ?? ''}` }] };
});
await server.connect(new StdioServerTransport());
