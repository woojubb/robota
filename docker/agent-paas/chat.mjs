// Backend example. Reuse session and run IDs to recover the same submission after a disconnect.
import { readFile } from 'node:fs/promises';
import { request } from 'node:http';
import { randomUUID } from 'node:crypto';

const [space, agent, release, message] = process.argv.slice(2);
const { ROBOTA_PROJECT_SOCKET, ROBOTA_PROJECT_TOKEN_FILE } = process.env;
if (
  !ROBOTA_PROJECT_SOCKET ||
  !ROBOTA_PROJECT_TOKEN_FILE ||
  !message ||
  !release ||
  ![space, agent].every((value) => /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}$/u.test(value))
) {
  throw new Error(
    'Set ROBOTA_PROJECT_SOCKET and ROBOTA_PROJECT_TOKEN_FILE, then run: node chat.mjs SPACE AGENT RELEASE MESSAGE',
  );
}
const token = (await readFile(ROBOTA_PROJECT_TOKEN_FILE, 'utf8')).trim();
const base = '/v1/spaces/' + space + '/agents/' + agent;
const session = process.env.ROBOTA_SESSION_ID || randomUUID();
const run = process.env.ROBOTA_RUN_ID || randomUUID();
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;
if (!uuid.test(session) || !uuid.test(run)) throw new Error('Invalid session or run UUID');
function control(method, path, body) {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        socketPath: ROBOTA_PROJECT_SOCKET,
        path,
        method,
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('error', reject);
        res.on('end', () => {
          try {
            if (res.statusCode !== 200)
              throw new Error('Project API returned HTTP ' + res.statusCode);
            resolve(JSON.parse(Buffer.concat(chunks).toString()));
          } catch (error) {
            reject(error);
          }
        });
      },
    );
    req.on('error', reject);
    req.end(body && JSON.stringify(body));
  });
}
await control('PUT', base, { release });
const ticket = await control('POST', base + '/sessions/' + session + '/ticket');
if (new URL(ticket.url).protocol !== 'https:') throw new Error('Expected an HTTPS unit origin');
const headers = { authorization: 'Bearer ' + ticket.token, 'content-type': 'application/json' };
async function unit(method, suffix, body) {
  const res = await fetch(ticket.url + suffix, {
    method,
    headers,
    redirect: 'error',
    body: body && JSON.stringify(body),
  });
  if (!res.ok) throw new Error('Agent API returned HTTP ' + res.status);
  return res;
}
console.error('session=' + session + ' run=' + run);
await unit('PUT', '');
await unit('PUT', '/runs/' + run, { message });
const events = await unit('GET', '/runs/' + run + '/events');
for await (const chunk of events.body) process.stdout.write(chunk);
