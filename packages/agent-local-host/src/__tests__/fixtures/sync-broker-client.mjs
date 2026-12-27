import { SyncWorkspaceRootBrokerClient } from '../../workspace-root-broker-sync.ts';

const [endpoint, timeoutMs, lease] = process.argv.slice(2);
const client = new SyncWorkspaceRootBrokerClient(endpoint, { timeoutMs: Number(timeoutMs) });
if (lease) {
  // Keep the process alive on IPC until the test ends it without calling client.close().
  process.once('message', () => process.disconnect());
  process.send(client.request({ op: 'holdWriter', lease, relativePath: 'session_1/.writer' }));
} else {
  const answer = client.request({ op: 'ping' });
  client.close();
  process.send(answer, () => process.disconnect());
}
