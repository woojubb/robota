// Create a new private example policy on the deployment host, never in an image archive.
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const [inventory, destination, model, baseUrl] = process.argv.slice(2);
if (
  ![5, 6].includes(process.argv.length) ||
  !model ||
  model.length > 128 ||
  /[\r\n]/u.test(model)
) {
  throw new Error(
    'Usage: node init-project.mjs images.tsv NEW_POLICY_DIRECTORY MODEL [HTTPS_RELAY_BASE_URL]',
  );
}
if (baseUrl !== undefined) {
  const url = URL.canParse(baseUrl) && new URL(baseUrl);
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new Error('Supply an HTTPS relay base URL without credentials, a query or a fragment.');
  }
}
const roles = new Map();
for (const row of (await readFile(inventory, 'utf8')).trimEnd().split('\n')) {
  const [role, tag, id, platform] = row.split('\t');
  if (
    roles.has(role) ||
    platform !== 'linux/amd64' ||
    !/^sha256:[a-f0-9]{64}$/u.test(id) ||
    !/^[a-zA-Z0-9./_:-]+$/u.test(tag)
  )
    throw new Error('Invalid image inventory');
  roles.set(role, { tag, id });
}
for (const role of ['host', 'runtime', 'personal', 'guard', 'proxy']) {
  if (!roles.has(role)) throw new Error('Missing release image: ' + role);
}
const dir = resolve(destination);
await mkdir(dir, { mode: 0o700 });
const store = (name, value) =>
  writeFile(join(dir, name), value + '\n', { mode: 0o600, flag: 'wx' });
const token = randomBytes(32).toString('base64url');
const releases = [
  {
    id: 'basic@1',
    contract: 'basic-v1',
    stateSchema: 'basic-v1',
    imageId: roles.get('runtime').id,
  },
  {
    id: 'docs-helper@1',
    contract: 'basic-v1',
    stateSchema: 'basic-v1',
    imageId: roles.get('runtime').id,
    recipe: {
      instructions: 'Answer questions using the workspace knowledge when relevant.',
      knowledge: [{ title: 'Support', text: 'Contact support through the help center.' }],
    },
  },
  {
    id: 'personal@1',
    contract: 'personal-v1',
    stateSchema: 'personal-v1',
    imageId: roles.get('personal').id,
  },
];
await store('releases.json', JSON.stringify({ version: 1, releases }, null, 2));
await store(
  'projects.json',
  JSON.stringify(
    {
      version: 1,
      projects: [
        {
          id: 'docs',
          tokenHash: createHash('sha256').update(token).digest('hex'),
          releases: ['basic@1', 'docs-helper@1'],
          templates: ['basic@1'],
          maxInstances: 8,
          provider: { type: 'openai', model, ...(baseUrl && { baseUrl }) },
          keySource: 'account',
          apiKeyFile: '/run/robota-projects/provider.key',
        },
      ],
    },
    null,
    2,
  ),
);
// Keep the plaintext project credential outside the directory that the control plane mounts.
await writeFile(dir + '.project-token', token + '\n', { mode: 0o600, flag: 'wx' });
console.log(
  'Created project policy. Supply provider.key separately with mode 0600. The project credential is in the sibling .project-token file.',
);
