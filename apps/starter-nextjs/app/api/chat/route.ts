import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { createAgentRuntime } from '@robota-sdk/agent-framework';
import {
  AnthropicProvider,
  DEFAULT_ANTHROPIC_PROVIDER_MODEL,
} from '@robota-sdk/agent-provider/anthropic';
import { createNodeFrameworkHost } from '@robota-sdk/agent-framework/node';
import { createDefaultTools } from '@robota-sdk/agent-tools/defaults';

const host = createNodeFrameworkHost({ createDefaultTools });

export async function POST(request: NextRequest): Promise<NextResponse> {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    return NextResponse.json({ error: 'ANTHROPIC_API_KEY is not set' }, { status: 500 });
  }

  const body = (await request.json()) as { message?: unknown };
  const userMessage = typeof body.message === 'string' ? body.message : null;
  if (!userMessage) {
    return NextResponse.json({ error: 'message is required' }, { status: 400 });
  }

  const runtime = createAgentRuntime({
    host,
    cwd: process.cwd(),
    provider: new AnthropicProvider({ apiKey }),
  });

  // Anyone who can reach this route can talk to the agent, so the session loads no project
  // instruction files and has none of the built-in tools that run commands, read or change files,
  // reach the network or send files. Add your own tools with `additionalTools` and approve them by
  // name with `allowedTools`.
  const session = runtime.createSession({
    // The framework has no default model: name the one this route's Anthropic provider serves.
    model: DEFAULT_ANTHROPIC_PROVIDER_MODEL,
    bare: true,
    deniedTools: [
      'Shell',
      'Bash',
      'BackgroundProcess',
      'Read',
      'Write',
      'Edit',
      'Glob',
      'Grep',
      'WebFetch',
      'peer_send_file',
    ],
  });
  try {
    const turn = await session.submit(userMessage);
    const result = await turn.completed;
    return NextResponse.json({ reply: result.response });
  } finally {
    await session.shutdown();
  }
}
