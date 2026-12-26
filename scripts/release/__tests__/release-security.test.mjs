import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { expect, it } from 'vitest';
import { parse } from 'yaml';

import { releasePackages } from '../../harness/workspace-packages.mjs';

const root = new URL('../../../', import.meta.url);
const workflows = new URL('../../../.github/workflows/', import.meta.url);
const readWorkflow = (name) => parse(readFileSync(new URL(name, workflows), 'utf8'));
const stepIndex = (steps, predicate) => steps.findIndex(predicate);
function expectStepBefore(steps, first, second) {
  const firstIndex = stepIndex(steps, first);
  const secondIndex = stepIndex(steps, second);
  expect(firstIndex).toBeGreaterThanOrEqual(0);
  expect(secondIndex).toBeGreaterThanOrEqual(0);
  expect(firstIndex).toBeLessThan(secondIndex);
}

it.each([
  { tag: 'sdk-v1.2.3', accepted: true },
  { tag: 'v9.0.0', component: 'cli', accepted: true },
  { tag: 'sdk-agent-core-v1.2.3', accepted: false },
  { tag: 'v1.2.3', accepted: false },
  { tag: 'sdk-v9.0.0', accepted: false },
  { tag: 'sdk-v9.0.0', component: 'cli', accepted: false },
  { tag: 'sdk-v1.2.3', scope: '@another', accepted: false },
  { tag: 'sdk-v1.2.3', keyring: '1.2.4', accepted: false },
  { tag: 'sdk-v1.2.3', component: 'app', accepted: false },
])(
  'binds the release tag to the one version of its component: $tag $component $scope $keyring',
  ({ tag, component = 'sdk', scope = '@robota-sdk', keyring = '1.2.3', accepted }) => {
    const dir = mkdtempSync(join(tmpdir(), 'package-release-tag-'));
    try {
      const helper = 'scripts/harness/workspace-packages.mjs';
      cpSync(new URL(helper, root), join(dir, helper));
      for (const [name, version, isPrivate] of [
        ['agent-core', '1.2.3', false],
        ['agent-keyring', keyring, false],
        ['agent-cli', '9.0.0', false],
        ['private-package', '1.0.0', true],
      ]) {
        const pkg = join(dir, 'packages', name);
        mkdirSync(pkg, { recursive: true });
        writeFileSync(
          join(pkg, 'package.json'),
          JSON.stringify({ name: `@robota-sdk/${name}`, version, private: isPrivate }),
        );
      }
      const script = readWorkflow('publish.yml').jobs.prepare.steps.find(
        (step) =>
          step.name === 'Validate the tag and canonical product identity before publication',
      ).run;
      const environment = join(dir, 'github-env');
      writeFileSync(environment, '');
      const { status, stderr } = spawnSync('bash', ['-c', script], {
        cwd: dir,
        encoding: 'utf8',
        env: {
          ...process.env,
          RELEASE_COMPONENT: component,
          TAG: tag,
          PRODUCT_PACKAGE_SCOPE: scope,
          GITHUB_ENV: environment,
          PROJECT_RELEASE_TAG_PREFIX: 'v',
          PROJECT_NPM_REGISTRY_URL: 'https://registry.example',
          PRODUCT_CONFIG_SHA256: 'a'.repeat(64),
        },
      });
      expect(status === 0, stderr).toBe(accepted);
      expect(readFileSync(environment, 'utf8')).toBe(
        accepted ? `RELEASE_VERSION=${component === 'cli' ? '9.0.0' : '1.2.3'}\n` : '',
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

it('gives the publishing identity to the approved upload job alone and no input to a shell line', () => {
  const publish = readWorkflow('publish.yml');
  expect(Object.keys(publish.on)).toEqual(['workflow_dispatch']);
  expect(Object.keys(publish.on.workflow_dispatch.inputs).sort()).toEqual(['component', 'tag']);
  expect(publish.permissions).toEqual({ contents: 'read' });
  expect(publish.jobs.prepare.permissions).toEqual({ contents: 'read' });
  expect(publish.jobs.prepare.if).toBe("github.ref == 'refs/heads/main'");
  expect(publish.jobs.publish.permissions).toEqual({
    contents: 'read',
    'id-token': 'write',
    attestations: 'write',
  });
  expect(publish.jobs.receipt.permissions).toEqual({ actions: 'read', contents: 'write' });
  expect(Object.entries(publish.jobs).filter(([, job]) => job.environment)).toEqual([
    ['publish', expect.objectContaining({ environment: 'npm-publish' })],
  ]);
  const uploads = Object.entries(publish.jobs).filter(([, job]) =>
    job.steps.some((step) => step.run?.includes('--trusted')),
  );
  expect(uploads.map(([name]) => name)).toEqual(['publish']);
  for (const step of Object.values(publish.jobs).flatMap((job) => job.steps))
    expect(step.run ?? '', step.name).not.toContain('${{');
  const bind = publish.jobs.prepare.steps.find((step) => step.id === 'release').run;
  expect(bind).toContain(
    '[ "$tag_commit" != "$GITHUB_SHA" ] || [ "$main_commit" != "$GITHUB_SHA" ]',
  );
});

/** Runs one shell step of the desktop release workflow in a workspace whose app is at 4.5.6. */
function runDesktopStep(job, name, env) {
  const dir = mkdtempSync(join(tmpdir(), 'app-release-tag-'));
  try {
    mkdirSync(join(dir, 'apps/agent-app'), { recursive: true });
    writeFileSync(join(dir, 'apps/agent-app/package.json'), JSON.stringify({ version: '4.5.6' }));
    const script = readWorkflow('release-desktop-app.yml').jobs[job].steps.find(
      (step) => step.name === name,
    ).run;
    return spawnSync('bash', ['-c', script], {
      cwd: dir,
      encoding: 'utf8',
      env: {
        ...process.env,
        PRODUCT_WORKSPACE: dir,
        GITHUB_ENV: join(dir, 'env'),
        GITHUB_OUTPUT: join(dir, 'output'),
        ...env,
      },
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

it.each([
  { tag: 'app-v4.5.6', accepted: true },
  { tag: 'app-v4.5.7', accepted: false },
  { tag: 'sdk-agent-core-v4.5.6', accepted: false },
])('binds an independent app tag to its desktop version: $tag', ({ tag, accepted }) => {
  const { status, stderr } = runDesktopStep('desktop', 'Validate configured release tag', {
    TAG: tag,
    PROJECT_RELEASE_TAG_PREFIX: 'v',
  });
  expect(status === 0, stderr).toBe(accepted);
});

it.each(
  ['desktop', 'await-published-assets'].flatMap((job) => [
    { job, event: 'push', tag: 'app-v4.5.6', accepted: true },
    { job, event: 'workflow_dispatch', tag: 'app-v4.5.6', accepted: false },
    { job, event: 'workflow_dispatch', tag: 'v4.5.6', accepted: true },
  ]),
)('resolves the release tag in $job: $event of $tag', ({ job, event, tag, accepted }) => {
  const { status, stderr } = runDesktopStep(job, 'Resolve release tag', {
    GITHUB_EVENT_NAME: event,
    INPUT_TAG: tag,
    REF_NAME: tag,
  });
  expect(status === 0, stderr).toBe(accepted);
});

it('schedules verification of the published app only after the desktop job succeeds', () => {
  const condition = readWorkflow('release-desktop-app.yml').jobs['await-published-assets'].if.slice(
    3,
    -2,
  );
  const evaluate = Function('github', 'needs', 'cancelled', 'startsWith', `return (${condition});`);
  const event = { event_name: 'push', ref: 'refs/tags/app-v4.5.6', event: { inputs: {} } };
  const passes = (desktop) =>
    evaluate(
      event,
      { desktop: { result: desktop } },
      () => false,
      (value, prefix) => value.startsWith(prefix),
    );
  expect(passes('success')).toBe(true);
  expect(passes('failure')).toBe(false);
});

it('admits release effects only after binding them to reviewed source', () => {
  const publish = readWorkflow('publish.yml');
  expect(publish.concurrency.group).toBe('npm-publish-${{ inputs.component }}');
  expect(publish.on.workflow_dispatch.inputs.tag.required).toBe(true);
  expect(publish.on.workflow_dispatch.inputs.product_env).toBeUndefined();
  expect(publish.jobs.publish.permissions.contents).toBe('read');
  const prepareSteps = publish.jobs.prepare.steps;
  const publishSteps = publish.jobs.publish.steps;
  for (const steps of [prepareSteps, publishSteps]) {
    expect(
      steps.find((step) => step.uses === 'actions/checkout@v7').with['persist-credentials'],
    ).toBe(false);
  }
  expectStepBefore(
    prepareSteps,
    (step) => step.name === 'Bind publication to the release tag and protected main',
    (step) => step.uses === 'pnpm/action-setup@v6',
  );
  expectStepBefore(
    prepareSteps,
    (step) => step.name === 'Validate the tag and canonical product identity before publication',
    (step) => step.name === 'Prepare the configured product packages once',
  );
  expect(publish.jobs.publish.needs).toBe('prepare');
  expect(
    publishSteps.find((step) => step.uses === 'actions/download-artifact@v7').with['artifact-ids'],
  ).toBe('${{ needs.prepare.outputs.artifact_id }}');
  expectStepBefore(
    publishSteps,
    (step) => step.name === 'Restore the exact prepared publication',
    (step) => step.name === 'Publish only missing packages from the retained tarballs',
  );
  const restore = publishSteps.find(
    (step) => step.name === 'Restore the exact prepared publication',
  ).run;
  expect(restore).toContain('data.RELEASE_SOURCE_COMMIT !== process.env.GITHUB_SHA');
  expect(restore).toContain('data.RELEASE_TAG !== process.env.TAG');
  expect(restore).toContain('data.RELEASE_COMPONENT !== process.env.COMPONENT');
  expect(
    publishSteps.some((step) => step.name === 'Preserve the tag-bound registry integrity manifest'),
  ).toBe(true);
  expect(publishSteps.some((step) => step.name === 'Attest the durable release receipt')).toBe(
    true,
  );
  expect(publish.jobs.receipt.permissions.contents).toBe('write');
  expect(publish.jobs.receipt.needs).toBe('publish');
  const receiptPublish = publish.jobs.receipt.steps.find(
    (step) => step.name === 'Preserve the attested receipt with the release',
  ).run;
  expect(receiptPublish).toContain('gh release create');
  expect(receiptPublish).toMatch(/gh release create[\s\S]+\|\|[\s\S]+gh release view/u);

  const image = readWorkflow('release-image.yml');
  const imageCondition = Function('github', `return (${image.jobs.resolve.if.slice(3, -2)});`);
  const event = (title) => ({
    event_name: 'workflow_run',
    repository: 'owner/repo',
    event: {
      workflow_run: {
        conclusion: 'success',
        display_title: title,
        event: 'workflow_dispatch',
        head_branch: 'main',
        head_repository: { full_name: 'owner/repo' },
      },
    },
  });
  expect(imageCondition(event('Publish SDK to npm'))).toBe(false);
  expect(imageCondition(event('Publish CLI to npm'))).toBe(true);
  const resolveSteps = image.jobs.resolve.steps;
  expectStepBefore(
    resolveSteps,
    (step) => step.name === 'Bind the published source before executing repository dependencies',
    (step) => step.uses === 'pnpm/action-setup@v6',
  );
  expect(
    resolveSteps.some(
      (step) => step.name === 'Verify npm is the tarball published from this exact tag',
    ),
  ).toBe(true);
  const productGeneration = resolveSteps.find(
    (step) => step.name === 'Generate selected product workspace',
  );
  expect(productGeneration.run).toContain('--github-env "$GITHUB_ENV"');
  const integrity = resolveSteps.find(
    (step) => step.name === 'Verify npm is the tarball published from this exact tag',
  );
  expect(integrity.run).toContain('--source-ref refs/heads/main');
  expect(integrity.run).toContain('--source-digest "$tag_commit"');
  expect(integrity.run).toContain('dependencyNames?.length !== 1');
  expect(image.jobs.image.needs).toBe('resolve');
  expect(image.jobs.image.steps.find((step) => step.uses === 'actions/checkout@v7').with.ref).toBe(
    '${{ needs.resolve.outputs.commit }}',
  );

  const native = readWorkflow('release-bun-binaries.yml');
  expect(native.on.push.tags).toContain('!sdk-*');
  expect(native.on.push.tags).toContain('!app-*');
  const nativeSteps = native.jobs['build-bun'].steps;
  expectStepBefore(
    nativeSteps,
    (step) => step.name === 'Bind a release build to protected main history',
    (step) => step.name === 'Install dependencies',
  );
  const nativePublish = native.jobs['publish-bun'].steps.find(
    (step) => step.name === 'Publish all six assets once',
  ).run;
  expect(nativePublish).toMatch(/gh release create[\s\S]+\|\|[\s\S]+gh release view/u);

  const desktop = readWorkflow('release-desktop-app.yml');
  expect(desktop.on.push.tags).toContain('!sdk-*');
  expect(desktop.on.workflow_dispatch.inputs.publish).toBeUndefined();
  expect(desktop.on.workflow_dispatch.inputs.source_ref).toBeUndefined();
  const desktopSteps = desktop.jobs.desktop.steps;
  expectStepBefore(
    desktopSteps,
    (step) => step.name === 'Bind published installers to protected main history',
    (step) => step.name === 'Install dependencies',
  );
  const productCheckout = desktopSteps.find((step) => step.uses === 'actions/checkout@v7');
  expect(productCheckout.with['persist-credentials']).toBe(false);

  const tagger = readWorkflow('release-tag-on-version-bump.yml');
  for (const workflow of [publish, image, native, desktop, tagger]) {
    expect(JSON.stringify(workflow)).toContain('+refs/heads/main:refs/remotes/origin/main');
  }

  const dockerfile = readFileSync(
    new URL('../../../docker/robota/Dockerfile', import.meta.url),
    'utf8',
  );
  expect(dockerfile).toContain('npm ci --omit=dev --ignore-scripts');
  expect(dockerfile).toContain('ROBOTA_LOCK_SHA256');
  expect(dockerfile).toContain('validate-release-lock.mjs');
  expect(dockerfile).not.toContain(
    'npm install --omit=dev --no-audit --no-fund "@robota-sdk/agent-cli@',
  );
});

const VALID_LOCK = {
  name: 'robota-release-image',
  lockfileVersion: 3,
  packages: {
    '': {
      name: 'robota-release-image',
      dependencies: { '@robota-sdk/agent-cli': '1.2.3' },
    },
    'node_modules/@robota-sdk/agent-cli': {
      version: '1.2.3',
      resolved: 'https://registry.npmjs.org/@robota-sdk/agent-cli/-/agent-cli-1.2.3.tgz',
      integrity: 'sha512-dGVzdA==',
    },
  },
};
/** Runs the image's lock validator once; the pinned digest defaults to the written bytes. */
function validateLock(change, expectedDigest) {
  const scratch = mkdtempSync(join(tmpdir(), 'release-lock-validator-'));
  try {
    const lockPath = join(scratch, 'package-lock.json');
    const packagePath = join(scratch, 'package.json');
    const lock = structuredClone(VALID_LOCK);
    change(lock);
    const bytes = Buffer.from(`${JSON.stringify(lock)}\n`);
    writeFileSync(lockPath, bytes);
    const result = spawnSync(
      process.execPath,
      [
        fileURLToPath(new URL('../../../docker/robota/validate-release-lock.mjs', import.meta.url)),
        lockPath,
        packagePath,
      ],
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          ROBOTA_VERSION: '1.2.3',
          ROBOTA_LOCK_SHA256: expectedDigest ?? createHash('sha256').update(bytes).digest('hex'),
        },
      },
    );
    const written = result.status === 0 ? JSON.parse(readFileSync(packagePath, 'utf8')) : undefined;
    return { ...result, written };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

it('accepts the reviewed registry image lock and writes its one dependency', () => {
  const result = validateLock(() => {});
  expect(result.status, result.stderr).toBe(0);
  expect(result.written.dependencies).toEqual({ '@robota-sdk/agent-cli': '1.2.3' });
});

it('rejects a registry image lock whose digest is not the pinned one', () => {
  expect(validateLock(() => {}, '0'.repeat(64)).status).toBe(1);
});

it.each([
  ['a second root dependency', (lock) => (lock.packages[''].dependencies.extra = '1.0.0')],
  [
    'another installed version',
    (lock) => (lock.packages['node_modules/@robota-sdk/agent-cli'].version = '9.9.9'),
  ],
  [
    'a tarball from another registry',
    (lock) =>
      (lock.packages['node_modules/@robota-sdk/agent-cli'].resolved =
        'https://attacker.example/agent-cli.tgz'),
  ],
])('rejects a registry image lock with %s', (_case, change) => {
  expect(validateLock(change).status).toBe(1);
});

/**
 * Runs the integrity manifest script once over the reviewed tarballs, against a stand-in registry and npm
 * that serve `published(integrity)` for each, and hands the result to `check`.
 */
function generateManifest(
  { packed = ['agent-cli'], published = (integrity) => integrity, env = {} },
  check,
) {
  const scratch = mkdtempSync(join(tmpdir(), 'release-integrity-'));
  try {
    const pack = join(scratch, 'pack');
    const bin = join(scratch, 'bin');
    mkdirSync(pack, { recursive: true });
    mkdirSync(bin);
    const fetchStub = join(scratch, 'fetch-stub.mjs');
    // The registry waits are skipped, not shortened: each sleep advances a fake clock and returns at once.
    writeFileSync(
      fetchStub,
      `
      const realSetTimeout = globalThis.setTimeout;
      const realNow = Date.now.bind(Date);
      let skew = 0;
      Date.now = () => realNow() + skew;
      globalThis.setTimeout = (callback, ms, ...args) => { skew += ms; return realSetTimeout(callback, 0, ...args); };
      const integrity = JSON.parse(process.env.FIXTURE_INTEGRITY);
      globalThis.fetch = async (url) => ({
        ok: true, status: 200,
        json: async () => ({
          versions: { '1.2.3': { dist: { integrity: integrity[decodeURIComponent(String(url)).split('/').slice(-2).join('/')] } } },
          'dist-tags': { latest: '1.2.3' } })
      });
    `,
    );
    const integrity = Object.fromEntries(
      packed.map((name) => {
        const payload = join(scratch, name);
        mkdirSync(join(payload, 'package'), { recursive: true });
        writeFileSync(
          join(payload, 'package', 'package.json'),
          JSON.stringify({ name: `@robota-sdk/${name}`, version: '1.2.3' }),
        );
        const tarball = join(pack, `${name}.tgz`);
        execFileSync('tar', ['-czf', tarball, '-C', payload, 'package']);
        const digest = createHash('sha512').update(readFileSync(tarball)).digest('base64');
        return [`@robota-sdk/${name}`, `sha512-${digest}`];
      }),
    );
    const npm = join(bin, 'npm');
    writeFileSync(
      npm,
      `#!/bin/sh
if [ "$1" = install ]; then
  echo "$*" >> "$FIXTURE_NPM_CALLS"
  if [ "$(wc -l < "$FIXTURE_NPM_CALLS" | tr -d ' ')" -le "\${FIXTURE_NPM_LAG:-0}" ]; then
    echo "npm error code ETARGET" >&2
    echo "npm error notarget No matching version found for @robota-sdk/agent-cli@1.2.3." >&2
    exit 1
  fi
  node -e 'const fs=require("fs"); const pkg=require("./package.json"); const served=JSON.parse(process.env.FIXTURE_INTEGRITY); const entries=Object.entries(pkg.dependencies).map(([name,version])=>["node_modules/"+name,{version,integrity:process.env.FIXTURE_LOCK_INTEGRITY || served[name]}]); fs.writeFileSync("package-lock.json", JSON.stringify({name:pkg.name,lockfileVersion:3,packages:{"":{name:pkg.name,dependencies:pkg.dependencies},...Object.fromEntries(entries)}}));'
else
  exit 2
fi
`,
    );
    chmodSync(npm, 0o755);
    const output = join(scratch, 'manifest.json');
    const lockOutput = join(scratch, 'package-lock.json');
    const npmCalls = join(scratch, 'npm-calls');
    const result = spawnSync(
      process.execPath,
      [
        fileURLToPath(new URL('../../publish/generate-integrity-manifest.mjs', import.meta.url)),
        pack,
        output,
      ],
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH}`,
          PROJECT_NPM_REGISTRY_URL: 'https://registry.example',
          RELEASE_TAG: 'v1.2.3',
          RELEASE_SOURCE_COMMIT: 'a'.repeat(40),
          PRODUCT_CONFIG_SHA256: 'b'.repeat(64),
          PRODUCT_PACKAGE_SCOPE: '@robota-sdk',
          RELEASE_VERSION: '1.2.3',
          RELEASE_INSTALL_LOCK: lockOutput,
          FIXTURE_INTEGRITY: JSON.stringify(
            Object.fromEntries(
              Object.entries(integrity).map(([name, own]) => [name, published(own)]),
            ),
          ),
          FIXTURE_NPM_CALLS: npmCalls,
          NODE_OPTIONS: `--import=${pathToFileURL(fetchStub).href}`,
          ...env,
        },
      },
    );
    check({
      ...result,
      integrity,
      manifest: () => JSON.parse(readFileSync(output, 'utf8')),
      lock: () => readFileSync(lockOutput),
      npmCalls: () => readFileSync(npmCalls, 'utf8').trim().split('\n'),
    });
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** The manifest and lock that a confirmed publication of `names` leaves behind. */
function expectReceipt(result, names) {
  expect(result.status, result.stderr).toBe(0);
  const lock = result.lock();
  const manifest = result.manifest();
  expect(manifest).toMatchObject({
    tag: 'v1.2.3',
    sourceCommit: 'a'.repeat(40),
    productConfigSha256: 'b'.repeat(64),
    packageScope: '@robota-sdk',
    registry: 'https://registry.example',
    installLockSha256: createHash('sha256').update(lock).digest('hex'),
  });
  expect(manifest.packages.map(({ name }) => name).sort()).toEqual([...names].sort());
  const locked = JSON.parse(lock).packages;
  for (const { name, ...own } of manifest.packages) {
    expect(own).toEqual({ version: '1.2.3', integrity: result.integrity[name] });
    expect(locked[`node_modules/${name}`]).toMatchObject(own);
  }
}

const sdkPackages = releasePackages(fileURLToPath(root), 'sdk').map(({ name }) => name);
const packedSdk = sdkPackages.map((name) => name.split('/')[1]);

it('generates the CLI release manifest and lock from the reviewed tarball', () => {
  generateManifest({}, (result) => expectReceipt(result, ['@robota-sdk/agent-cli']));
});

it('generates one SDK release manifest and lock for the whole set', () => {
  generateManifest({ packed: packedSdk, env: { RELEASE_COMPONENT: 'sdk' } }, (result) =>
    expectReceipt(result, sdkPackages),
  );
});

it('refuses an SDK release that lacks a package', () => {
  generateManifest({ packed: packedSdk.slice(1), env: { RELEASE_COMPONENT: 'sdk' } }, (result) => {
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`${sdkPackages[0]} is missing`);
  });
});

it('refuses a CLI tarball in an SDK release', () => {
  generateManifest({ env: { RELEASE_COMPONENT: 'sdk' } }, (result) =>
    expect(result.status).toBe(1),
  );
});

it('refuses a registry integrity that differs from the reviewed tarball', () => {
  generateManifest({ published: () => 'sha512-wrong' }, (result) => {
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('differs from the reviewed tarball');
  });
});

it('refuses a release lock that selects other bytes', () => {
  generateManifest({ env: { FIXTURE_LOCK_INTEGRITY: 'sha512-other' } }, (result) => {
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('does not select the reviewed');
  });
});

// The script's own part of the lag retry: npm's stderr is captured, shown and recognised.
it('retries the release lock while npm still reports the confirmed version as missing', () => {
  generateManifest({ env: { FIXTURE_NPM_LAG: '3' } }, (result) => {
    expect(result.status, result.stderr).toBe(0);
    expect(result.npmCalls()).toHaveLength(4);
    expect(result.npmCalls()[0]).toContain('--prefer-online');
    expect(result.stderr).toContain('No matching version found');
  });
});

// Every command of a workflow's shell steps, with line continuations joined so one command is one line.
const workflowCommands = (name) =>
  Object.values(readWorkflow(name).jobs)
    .flatMap((job) => job.steps ?? [])
    .flatMap((step) => (step.run ?? '').replace(/\\\n\s*/g, ' ').split('\n'));

it('never lets a release producer take Latest', () => {
  for (const name of ['publish.yml', 'release-bun-binaries.yml', 'release-desktop-app.yml']) {
    const commands = workflowCommands(name);
    const creates = commands.filter((line) => line.includes('gh release create'));
    expect(creates.length, name).toBeGreaterThan(0);
    for (const line of creates) expect(line, name).toContain('--latest=false');
    // Editing a release must not move Latest either: `--latest` is only ever `--latest=false`.
    expect(
      commands.filter((line) => /--latest(?!=false)/.test(line)),
      name,
    ).toEqual([]);
  }
});

it('marks Latest in one write-scoped job, only once every producer is verified', () => {
  const verification = readWorkflow('release-macos-verification.yml');
  expect(verification.permissions.contents).toBe('read');
  const writers = Object.entries(verification.jobs)
    .filter(([, job]) => job.permissions?.contents === 'write')
    .map(([name]) => name);
  expect(writers).toEqual(['mark-latest']);

  const markLatest = verification.jobs['mark-latest'];
  expect(markLatest.needs).toEqual(['prerequisites', 'verify']);
  const evaluate = Function('needs', 'cancelled', `return (${markLatest.if.slice(3, -2)});`);
  const runs = (verify, cancelled = false) =>
    evaluate({ verify: { result: verify } }, () => cancelled);
  expect(runs('success')).toBe(true);
  for (const result of ['failure', 'skipped', 'cancelled']) expect(runs(result)).toBe(false);
  expect(runs('success', true)).toBe(false);

  expect(markLatest.env.READY_TAGS).toBe(
    "${{ join(fromJSON(needs.prerequisites.outputs.matrix).*.tag, ' ') }}",
  );
  const checkout = markLatest.steps.find((step) => step.uses === 'actions/checkout@v7');
  expect(checkout.with.ref).toBe('${{ github.workflow_sha }}');
  expect(checkout.with['persist-credentials']).toBe(false);
  // The tag list reaches the script through the environment, never through the script text.
  expect(markLatest.steps.find((step) => step.run).run).toBe(
    'node scripts/release/mark-latest-release.mjs',
  );
});
