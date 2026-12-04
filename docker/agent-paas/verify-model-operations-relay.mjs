// Synthetic service used only by verify-model-operations.mjs, inside its no-network namespace.
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';

const records = [];
const authorized = 'Bearer ' + process.env.FIXTURE_KEY;
const rotated = 'Bearer ' + process.env.FIXTURE_ROTATED;
const probe = 'Bearer ' + process.env.FIXTURE_PROBE;
const scenarioPattern = /fixture-(normal|retry|tool|partial|hold|after|rollback)/u;

function respond(res, status, json, headers = {}) {
  res
    .writeHead(status, { 'content-type': 'application/json', ...headers })
    .end(JSON.stringify(json));
}

createServer(async (req, res) => {
  if (![authorized, rotated, probe].includes(req.headers.authorization))
    return respond(res, 403, {});
  if (req.method === 'GET' && req.url === '/audit' && req.headers.authorization === authorized)
    return respond(res, 200, records);
  if (req.method !== 'POST' || req.url !== '/v1/chat/completions') return respond(res, 404, {});
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks);
  const { messages, model, stream, tools } = JSON.parse(raw);
  const latest = messages.findLast((m) => m.role === 'user');
  const scenario = scenarioPattern.exec(JSON.stringify(latest))?.[1] ?? 'normal';
  const key = req.headers['idempotency-key'] ?? null;
  const followup = messages.at(-1)?.role === 'tool';
  const again = records.some((row) => row.key === key && key !== null);
  records.push({
    key,
    bodyHash: createHash('sha256').update(raw).digest('hex'),
    scenario,
    followup,
  });
  if (req.headers.authorization === probe) {
    if (latest?.content !== 'Reply OK.' || key !== null || tools?.length)
      return respond(res, 400, {});
    records.at(-1).probeDeniedBeforeDispatch = true;
    return respond(res, 503, {});
  }
  if (scenario === 'retry' && !again) {
    return respond(
      res,
      503,
      {},
      { 'x-robota-operation-status': 'not-dispatched', 'idempotency-key': key ?? 'missing' },
    );
  }
  if (scenario === 'hold') return; // released only when the client container exits
  const offered = tools?.map((item) => item.function.name) ?? [];
  const name = offered.includes('SearchKnowledge') ? 'SearchKnowledge' : 'ConnectorList';
  const withTool = scenario === 'tool' && !followup;
  if (withTool && !offered.includes(name)) return respond(res, 400, {});
  const choice = withTool
    ? {
        role: 'assistant',
        tool_calls: [
          {
            ...(stream && { index: 0 }),
            type: 'function',
            id: 'call_fixture',
            function: {
              name,
              arguments: name === 'SearchKnowledge' ? '{"query":"fixture"}' : '{}',
            },
          },
        ],
      }
    : {
        role: 'assistant',
        content: scenario === 'partial' ? 'unfinished fixture' : 'fixture-reply',
      };
  const frame = {
    id: 'completion_fixture',
    model,
    created: 1,
    object: stream ? 'chat.completion.chunk' : 'chat.completion',
    choices: [
      {
        index: 0,
        finish_reason: scenario === 'partial' ? null : withTool ? 'tool_calls' : 'stop',
        ...(stream ? { delta: choice } : { message: choice }),
      },
    ],
  };
  if (!stream) return respond(res, 200, frame);
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.write('data: ' + JSON.stringify(frame) + '\n\n');
  if (scenario === 'partial') return setTimeout(() => res.destroy(), 200);
  res.end('data: [DONE]\n\n');
}).listen(18988, '127.0.0.1');
