import { STOP_STEPS } from '../port.js';

/** A distinct exit code for each stop step, in protocol order. */
export const FIRST_STOP_STEP_EXIT = 40;

/** The channel a managed unit listens on: the loopback address and port the contract fixes. */
export const MAINTENANCE_PORT = 7362;
/** The helper gives up by itself before the host's own bound on the whole exec. */
const HELPER_TIMEOUT_MS = 8_000;
/** A unit's answer is one short JSON object. */
const ANSWER_LIMIT = 4_096;

/**
 * The program the engine runs inside a unit to deliver one signed request. It reads the request
 * from its environment (never its arguments), sends it to the literal loopback address, closes its
 * side of the connection, and exits with the one status the host trusts: 0 for the answer the
 * action hoped for (`idle`, `released`, `stopping`), 2 for `busy`, 3, 4 and 5 for the three ways
 * the unit turns a request down (`unsupported`, `conflict`, `denied`), 40–45 for a stop that failed
 * at a known step, 6 for any other failed stop, and 1 for a unit that never answers or hangs
 * up first. It exits only once its connection is closed, so a unit that ends may wait for that
 * before it exits.
 */
export function maintenanceHelperScript(port: number, timeoutMs: number): string {
  return `
const net = require('node:net');
const expected = {
  quiesce: { idle: 0, busy: 2 },
  resume: { released: 0 },
  stop: { stopping: 0, busy: 2, failed: 6 },
};
const turnedDown = { unsupported: 3, conflict: 4, denied: 5 };
const stopSteps = ${JSON.stringify(STOP_STEPS)};
const request = process.env.PERSONAL_AGENT_MAINTENANCE_REQUEST;
let action;
try { action = JSON.parse(request).action; } catch (error) { process.exit(1); }
if (!Object.prototype.hasOwnProperty.call(expected, action)) process.exit(1);
setTimeout(() => process.exit(1), ${timeoutMs});
const socket = net.connect({ host: '127.0.0.1', port: ${port} });
let answer = '';
let done = false;
const finish = (code) => {
  if (done) return;
  done = true;
  socket.once('close', () => process.exit(code));
  setTimeout(() => process.exit(code), 1000);
  socket.destroy();
};
socket.on('connect', () => socket.end(request));
socket.on('error', () => finish(1));
socket.on('end', () => finish(1));
socket.on('data', (chunk) => {
  answer += chunk.toString('utf8');
  if (answer.length > ${ANSWER_LIMIT}) return finish(1);
  let status, step;
  try { ({ status, step } = JSON.parse(answer)); } catch (error) { return; }
  if (action === 'stop' && status === 'failed') {
    const index = stopSteps.indexOf(step);
    if (index >= 0) return finish(${FIRST_STOP_STEP_EXIT} + index);
  }
  if (Object.prototype.hasOwnProperty.call(turnedDown, status)) return finish(turnedDown[status]);
  const known = expected[action];
  finish(typeof status === 'string' && Object.prototype.hasOwnProperty.call(known, status) ? known[status] : 1);
});
`;
}

export const MAINTENANCE_HELPER = maintenanceHelperScript(MAINTENANCE_PORT, HELPER_TIMEOUT_MS);
