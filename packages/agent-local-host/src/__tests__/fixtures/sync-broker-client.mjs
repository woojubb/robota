import { SyncWorkspaceRootBrokerClient } from '../../workspace-root-broker-sync.ts';

const [endpoint, timeoutMs] = process.argv.slice(2);
const client = new SyncWorkspaceRootBrokerClient(endpoint, { timeoutMs: Number(timeoutMs) });
const answer = client.request({ op: 'ping' });
client.close();
process.send(answer, () => process.disconnect());
