// Synthetic OpenAI fixture used only inside a disposable verification unit.
import { createServer } from 'node:http';

createServer(async (req, res) => {
  if (
    req.url !== '/v1/chat/completions' ||
    req.headers.authorization !== `Bearer ${process.env.FIXTURE_KEY}`
  ) {
    res.writeHead(400).end();
    return;
  }
  let input = '';
  for await (const chunk of req) input += chunk;
  const { messages, stream } = JSON.parse(input);
  if (JSON.stringify(messages.at(-1)).includes('hold-until-release-check')) {
    await new Promise((resolve) => setTimeout(resolve, 8000));
  }
  const system = messages.filter((m) => ['system', 'developer'].includes(m.role));
  const version = /Document helper revision ([12])/u.exec(JSON.stringify(system))?.[1];
  const content = version ? `fixture-reply-v${version}` : 'fixture-reply';
  const choice = { role: 'assistant', content };
  const result = {
    id: 'fixture',
    model: 'fixture-model',
    created: 1,
    object: stream ? 'chat.completion.chunk' : 'chat.completion',
    choices: [
      { index: 0, finish_reason: 'stop', ...(stream ? { delta: choice } : { message: choice }) },
    ],
  };
  res.setHeader('content-type', stream ? 'text/event-stream' : 'application/json');
  res.end(stream ? `data: ${JSON.stringify(result)}\n\ndata: [DONE]\n\n` : JSON.stringify(result));
}).listen(18988, '127.0.0.1');
