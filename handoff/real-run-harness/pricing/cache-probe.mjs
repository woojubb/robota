// Two identical streamed /v1/messages calls with a cache marker on a ~6K-token system prompt, through
// the gateway's Anthropic-compatible API. Reports usage (start + delta) and the gateway's cost per call.
// Never prints the key.
import https from 'node:https';
const KEY = process.env.AI_GATEWAY_API_KEY;
const MODEL = process.env.PROBE_MODEL ?? 'claude-haiku-5-5';
const system = Array.from({ length: 600 }, (_, i) => `Rule ${i}: keep answers short and exact.`).join('\n');
function call(body) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = https.request({ host: 'ai-gateway.vercel.sh', path: '/v1/messages', method: 'POST', headers: { authorization: `Bearer ${KEY}`, 'anthropic-version': '2023-06-01', 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } }, (res) => { let t = ''; res.on('data', (c) => { t += c; }); res.on('end', () => resolve({ status: res.statusCode, text: t })); });
    req.on('error', reject); req.setTimeout(90000, () => req.destroy(new Error('timeout'))); req.write(data); req.end();
  });
}
for (const label of ['first', 'second']) {
  const r = await call({ model: MODEL, max_tokens: 16, stream: true, system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }], messages: [{ role: 'user', content: 'Reply with exactly: OK' }] });
  const usages = []; let cost;
  for (const line of r.text.split('\n')) {
    if (!line.startsWith('data:')) continue;
    try { const e = JSON.parse(line.slice(5)); const u = e.usage ?? e.message?.usage; if (u) usages.push({ type: e.type, ...u }); } catch {}
  }
  const costs = [...r.text.matchAll(/"cost":"?([0-9.eE-]+)"?/g)].map((m) => Number(m[1]));
  cost = costs.length ? costs[costs.length - 1] : undefined;
  console.log(JSON.stringify({ label, model: MODEL, status: r.status, usages, gatewayCost: cost, tail: r.status !== 200 ? r.text.slice(0, 300) : undefined }));
}
