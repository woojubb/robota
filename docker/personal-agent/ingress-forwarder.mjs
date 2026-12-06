// Byte forwarder run inside a hosted unit: it listens outside loopback and pipes each
// connection to the agent's loopback ports, so a proxy outside the unit's network namespace can
// reach an agent that binds loopback only. It adds nothing to the stream and trusts nothing in it.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import net from 'node:net';
import { constants } from 'node:os';
import { fileURLToPath } from 'node:url';

export const DEFAULT_PORTS = [7360, 7361];
/** Where the image keeps the agent's program; the bridge entrypoint starts it from this process's own Node. */
const AGENT_PROGRAM = '/opt/personal-agent/bin/personal-agent.mjs';

/**
 * Listens on `listenHost` for each port and pipes to the same port on `targetHost`. A port can also
 * be given as `{ listen, target }` when the two differ.
 */
export function startForwarder({ listenHost, targetHost = '127.0.0.1', ports = DEFAULT_PORTS }) {
  const servers = ports.map((entry) => {
    const listen = typeof entry === 'number' ? entry : entry.listen;
    const port = typeof entry === 'number' ? entry : entry.target;
    const server = net.createServer({ allowHalfOpen: true }, (client) => {
      const upstream = net.connect({ host: targetHost, port, allowHalfOpen: true });
      const close = () => {
        client.destroy();
        upstream.destroy();
      };
      client.on('error', close);
      upstream.on('error', close);
      // A closed client cannot read more. A closed upstream may still have bytes queued for the
      // client, so the client is ended and closed only once those are written.
      client.on('close', () => upstream.destroy());
      upstream.on('close', () => {
        client.once('finish', () => client.destroy());
        client.end();
      });
      client.pipe(upstream);
      upstream.pipe(client);
    });
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen({ host: listenHost, port: listen }, () => resolve(server));
    });
  });
  return Promise.all(servers).then((listening) => ({
    servers: listening,
    close: () => Promise.all(listening.map((s) => new Promise((done) => s.close(done)))),
  }));
}

async function runBridge() {
  await startForwarder({
    listenHost: '0.0.0.0',
    ports: [
      { listen: 7362, target: DEFAULT_PORTS[0] },
      { listen: 7363, target: DEFAULT_PORTS[1] },
    ],
  });
  // The program's `#!/usr/bin/env node` line would find the ordinary Node and leave the agent readable by
  // its own user, so it runs from the Node this forwarder runs from, which the image makes execute-only.
  const agent = spawn(process.execPath, [AGENT_PROGRAM, 'start', '--server'], { stdio: 'inherit' });
  process.once('SIGINT', () => agent.kill('SIGINT'));
  process.once('SIGTERM', () => agent.kill('SIGTERM'));
  const [code, signal] = await once(agent, 'exit');
  return code ?? 128 + constants.signals[signal];
}

function fail(error) {
  process.stderr.write(`ingress forwarder: ${error.message}\n`);
  process.exit(1);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === '--bridge') {
    runBridge().then((code) => process.exit(code), fail);
  } else {
    const listenHost = process.env.PERSONAL_AGENT_INGRESS_ADDR;
    if (!listenHost) {
      process.stderr.write('PERSONAL_AGENT_INGRESS_ADDR is not set\n');
      process.exit(2);
    }
    startForwarder({ listenHost }).catch(fail);
  }
}
