import { once } from 'node:events';
import { createServer } from 'node:http';

import { connectA2A } from '@robota-sdk/agent-a2a';
import { createA2ARouter } from '@robota-sdk/agent-a2a/express';
import { createA2ATool } from '@robota-sdk/agent-a2a/tool';
import express from 'express';

const app = express();
const server = createServer(app);
server.listen(0, '127.0.0.1');
await once(server, 'listening');
try {
  const origin = 'http://127.0.0.1:' + server.address().port;
  const secret = crypto.randomUUID();
  app.use(
    createA2ARouter({
      origin,
      name: 'Word counter',
      description: 'Counts the words in a public sentence.',
      version: '1.0.0',
      authenticate: (token) => (token === secret ? 'demo' : undefined),
      run: (text) => String(text.trim().split(/\s+/u).length),
    }),
  );
  const counter = await connectA2A(origin, {
    auth: { endpoint: origin + '/a2a', token: () => secret },
  });
  const sentence = 'Agents can work together';
  const tool = createA2ATool(counter, {
    name: 'count_words',
    description: 'Send the public sample to a remote word counter and return its word count.',
    approve: (text) => text === sentence,
  });
  const result = await tool.execute({ text: sentence });
  if (!result.success || result.data?.text !== '4') throw new Error('Unexpected word count.');
  console.log(counter.name, result.data.text);
} finally {
  server.close();
}
