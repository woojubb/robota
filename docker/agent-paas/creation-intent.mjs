import { createHash, createHmac } from 'node:crypto';
import { readFile } from 'node:fs/promises';

// Read the broker's generated relay key from stdin. Output the public request envelope only.
if (process.argv.length !== 3 || process.stdin.isTTY)
  throw new Error('Usage: node creation-intent.mjs intent.json < private-relay-key-file');
const intent = JSON.parse(await readFile(process.argv[2], 'utf8'));
const {
  projectId,
  space,
  slot,
  operationId,
  slotGeneration,
  ownerGeneration,
  credentialVersion,
  release,
} = intent;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;
const name = /^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/u;
if (
  typeof projectId !== 'string' ||
  !/^[a-z][a-z0-9-]{0,30}$/u.test(projectId) ||
  ![space, slot].every((v) => typeof v === 'string' && name.test(v)) ||
  ![operationId, ownerGeneration, credentialVersion].every(
    (v) => typeof v === 'string' && uuid.test(v),
  ) ||
  !Number.isSafeInteger(slotGeneration) ||
  slotGeneration < 1 ||
  typeof release !== 'string' ||
  !/^[a-z][a-z0-9-]{0,47}@[a-z0-9][a-z0-9.-]{0,63}$/u.test(release)
)
  throw new Error('Invalid creation intent fields');
const chunks = [];
let size = 0;
for await (const chunk of process.stdin) {
  size += chunk.length;
  if (size > 8192) throw new Error('Invalid relay credential');
  chunks.push(chunk);
}
const key = Buffer.concat(chunks).toString('utf8').trim();
if (Buffer.byteLength(key) < 32 || key.length > 4096 || /[\x00-\x1f\x7f]/u.test(key))
  throw new Error('Invalid relay credential');
const fields = [
  projectId,
  space,
  slot,
  operationId,
  slotGeneration,
  ownerGeneration,
  credentialVersion,
  release,
];
const digest = (array) => createHash('sha256').update(JSON.stringify(array)).digest('hex');
const binding = digest([projectId, space, slot]);
const keyProof = createHmac('sha256', key)
  .update(JSON.stringify(['robota-create-key-v1', ...fields]))
  .digest('hex');
console.log(
  JSON.stringify(
    {
      operationPath: `/v1/spaces/${space}/agents/${slot}/creation-operations/${operationId}`,
      stagedFilename: `${binding}.${operationId}.${credentialVersion}.key`,
      intentDigest: digest(['robota-create-intent-v1', ...fields, keyProof]),
      body: { slotGeneration, ownerGeneration, credentialVersion, release, keyProof },
    },
    null,
    2,
  ),
);
