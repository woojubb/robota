import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const components = {
  platform: 'apps/agent-server',
  desk: 'apps/agent-desk',
  assistant: 'apps/assistant',
};
const workflow = '.github/workflows/platform-deliver.yml';
const full = () => ({ platform: true, desk: true, assistant: true });

/** What the plan reads from the repository at `cwd`; a history that git cannot read is not an ancestor. */
export function gitRepository(cwd) {
  const git = (...args) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  return {
    head: () => git('rev-parse', 'HEAD'),
    isAncestor(ancestor, descendant) {
      try {
        git('merge-base', '--is-ancestor', ancestor, descendant);
        return true;
      } catch {
        return false;
      }
    },
    blobId: (ref, path) => git('rev-parse', ref + ':' + path),
    manifestsAt(ref) {
      const paths = git('ls-tree', '-r', '--name-only', '-z', ref).split('\0').filter(Boolean);
      const manifests = new Map();
      for (const path of paths) {
        if (
          !/^(apps|packages|examples)\/(?:[^/]+\/)?package\.json$/.test(path) &&
          !/^examples\/capabilities\/[^/]+\/package\.json$/.test(path) &&
          path !== 'scratch/package.json'
        )
          continue;
        const manifest = JSON.parse(git('show', ref + ':' + path));
        if (typeof manifest.name !== 'string' || manifests.has(manifest.name)) {
          throw new Error('Invalid workspace manifest');
        }
        manifests.set(manifest.name, { path: path.slice(0, -'/package.json'.length), manifest });
      }
      return manifests;
    },
    changedPaths: (from, to) =>
      git('diff', '--no-ext-diff', '--no-renames', '--name-only', '-z', from, to)
        .split('\0')
        .filter(Boolean),
  };
}

function dependencies(manifest) {
  return Object.entries({
    ...manifest.dependencies,
    ...manifest.devDependencies,
    ...manifest.optionalDependencies,
    ...manifest.peerDependencies,
  });
}

export function closure(manifests, root) {
  const byPath = new Map([...manifests.values()].map((entry) => [entry.path, entry]));
  const seen = new Set();
  function visit(path) {
    if (seen.has(path)) return;
    const entry = byPath.get(path);
    if (!entry) throw new Error('Missing delivery package');
    seen.add(path);
    for (const [name, version] of dependencies(entry.manifest)) {
      const linked = manifests.get(name);
      if (linked) {
        visit(linked.path);
      } else if (typeof version === 'string' && version.startsWith('workspace:')) {
        throw new Error('Unresolved workspace dependency');
      }
    }
  }
  visit(root);
  return seen;
}

function packagePath(path, known) {
  return [...known].find((dir) => path === dir || path.startsWith(dir + '/'));
}

function ignorable(path) {
  return (
    path === 'README.md' ||
    path === 'LICENSE' ||
    path.startsWith('docs/') ||
    path.startsWith('.github/ISSUE_TEMPLATE/')
  );
}

export function affectedComponents(oldManifests, newManifests, paths) {
  const allPackages = new Set([
    ...[...oldManifests.values()].map((entry) => entry.path),
    ...[...newManifests.values()].map((entry) => entry.path),
  ]);
  const oldClosures = Object.fromEntries(
    Object.entries(components).map(([name, root]) => [name, closure(oldManifests, root)]),
  );
  const newClosures = Object.fromEntries(
    Object.entries(components).map(([name, root]) => [name, closure(newManifests, root)]),
  );
  const result = { platform: false, desk: false, assistant: false };
  for (const path of paths) {
    if (ignorable(path)) continue;
    const owner = packagePath(path, allPackages);
    if (!owner) return full();
    for (const name of Object.keys(components)) {
      if (oldClosures[name].has(owner) || newClosures[name].has(owner)) result[name] = true;
    }
  }
  if (result.platform) return full();
  return result;
}

export function previousDeliverySucceeded(run, jobs, currentWorkflowMatches) {
  if (
    !run ||
    run.event !== 'push' ||
    run.head_branch !== 'main' ||
    run.status !== 'completed' ||
    run.conclusion !== 'success' ||
    run.run_attempt !== 1 ||
    !currentWorkflowMatches ||
    !Array.isArray(jobs)
  )
    return false;
  const byName = new Map(jobs.map((job) => [job.name, job]));
  if (
    byName.size !== jobs.length ||
    byName.get('staging')?.conclusion !== 'success' ||
    byName.get('production')?.conclusion !== 'success'
  )
    return false;
  const services = ['desk-staging', 'desk-production', 'assistant-staging', 'assistant-production'];
  if (services.some((name) => !['success', 'skipped'].includes(byName.get(name)?.conclusion))) {
    return false;
  }
  const noOp = byName.get('no-deployment')?.conclusion;
  return (
    noOp === 'skipped' ||
    (noOp === 'success' && services.every((name) => byName.get(name).conclusion === 'skipped'))
  );
}

function responseError(message, response) {
  const error = new Error(message);
  if (Number.isInteger(response.status) && response.status >= 100 && response.status <= 599) {
    error.status = response.status;
  }
  return error;
}

async function json(url, token) {
  if (typeof token !== 'string' || !token) throw new Error('Missing Actions token');
  const response = await fetch(url, {
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: 'Bearer ' + token,
      'X-GitHub-Api-Version': '2022-11-28',
    },
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw responseError('Actions API unavailable', response);
  return response.json();
}

export async function previousRun(repo, runNumber, runId, env = process.env) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error('Invalid repository');
  const base = 'https://api.github.com/repos/' + repo + '/actions';
  const response = await json(
    base + '/workflows/platform-deliver.yml/runs?per_page=100',
    env.GITHUB_TOKEN,
  );
  if (
    !Array.isArray(response.workflow_runs) ||
    !response.workflow_runs.some((run) => run.id === runId && run.run_number === runNumber)
  ) {
    throw new Error('Current delivery is not listed');
  }
  const run = response.workflow_runs.find((item) => item.run_number === runNumber - 1);
  if (!run) throw new Error('Immediately previous delivery is not listed');
  const completed = Date.parse(run.updated_at);
  if (
    !Number.isFinite(completed) ||
    response.workflow_runs.some(
      (item) =>
        item.run_number < runNumber - 1 &&
        (!Number.isFinite(Date.parse(item.updated_at)) || Date.parse(item.updated_at) >= completed),
    )
  ) {
    throw new Error('A later attempt may have changed deployment');
  }
  const jobResponse = await json(
    base + '/runs/' + run.id + '/jobs?per_page=100&filter=latest',
    env.GITHUB_TOKEN,
  );
  if (!Array.isArray(jobResponse.jobs) || jobResponse.total_count !== jobResponse.jobs.length) {
    throw new Error('Incomplete delivery jobs');
  }
  return { run, jobs: jobResponse.jobs };
}

export async function activeDeployment(name, environment, env = process.env) {
  if (
    !['staging', 'production'].includes(environment) ||
    !/^[0-9a-f]{32}$/.test(env.CLOUDFLARE_ACCOUNT_ID ?? '') ||
    !env.CLOUDFLARE_API_TOKEN
  )
    throw new Error('Missing deployment access');
  const script = {
    platform: 'robota-agent-server',
    desk: 'robota-agent-desk',
    assistant: 'robota-assistant',
  }[name];
  if (!script) throw new Error('Unknown service');
  const worker = script + (environment === 'staging' ? '-staging' : '');
  const url =
    'https://api.cloudflare.com/client/v4/accounts/' +
    env.CLOUDFLARE_ACCOUNT_ID +
    '/workers/scripts/' +
    worker +
    '/deployments?per_page=1';
  const response = await fetch(url, {
    headers: { Authorization: 'Bearer ' + env.CLOUDFLARE_API_TOKEN },
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw responseError('Deployment metadata unavailable', response);
  const body = await response.json();
  const deployment = body.result?.deployments?.[0];
  const message = deployment?.annotations?.['workers/message'];
  const commit = /^commit ([0-9a-f]{40})$/.exec(message ?? '')?.[1];
  const versions = deployment?.versions;
  const created = Date.parse(deployment?.created_on);
  if (
    body.success !== true ||
    !commit ||
    !Number.isFinite(created) ||
    !Array.isArray(versions) ||
    versions.length !== 1 ||
    versions[0].percentage !== 100 ||
    !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(versions[0].version_id)
  )
    throw new Error('Ambiguous active deployment');
  return { commit, created };
}

export async function plan(
  env = process.env,
  readPrevious = previousRun,
  readDeployment = activeDeployment,
  repository = gitRepository(),
) {
  if (
    env.GITHUB_EVENT_NAME !== 'push' ||
    env.GITHUB_REF !== 'refs/heads/main' ||
    env.GITHUB_RUN_ATTEMPT !== '1'
  )
    return { ...full(), reason: 'dispatch or retry' };
  let stage = 'run identity';
  try {
    const head = repository.head();
    if (
      head !== env.GITHUB_SHA ||
      !/^\d+$/.test(env.GITHUB_RUN_NUMBER ?? '') ||
      !/^\d+$/.test(env.GITHUB_RUN_ID ?? '') ||
      !['staging', 'production'].includes(env.DELIVERY_ENV)
    ) {
      throw new Error('Unknown run identity');
    }
    stage = 'Actions history';
    const { run, jobs } = await readPrevious(
      env.GITHUB_REPOSITORY,
      Number(env.GITHUB_RUN_NUMBER),
      Number(env.GITHUB_RUN_ID),
      env,
    );
    stage = 'previous delivery';
    const previousCompletion = Date.parse(run.updated_at);
    if (!Number.isFinite(previousCompletion) || !/^[0-9a-f]{40}$/.test(run.head_sha)) {
      throw new Error('Invalid previous delivery');
    }
    if (!repository.isAncestor(run.head_sha, head)) throw new Error('Unrelated previous delivery');
    const sameWorkflow =
      repository.blobId(run.head_sha, workflow) === repository.blobId(head, workflow);
    if (!previousDeliverySucceeded(run, jobs, sameWorkflow)) {
      throw new Error('Prior delivery is unverified');
    }
    stage = 'workspace manifests';
    const current = repository.manifestsAt(head);
    const oldGraphs = new Map();
    const decision = { platform: false, desk: false, assistant: false };
    for (const name of Object.keys(components)) {
      stage = 'live ' + name + ' deployment';
      const live = await readDeployment(name, env.DELIVERY_ENV, env);
      if (!/^[0-9a-f]{40}$/.test(live.commit) || live.created >= previousCompletion) {
        throw new Error('Unverified live deployment');
      }
      if (!repository.isAncestor(live.commit, head)) throw new Error('Unrelated live deployment');
      if (!oldGraphs.has(live.commit))
        oldGraphs.set(live.commit, repository.manifestsAt(live.commit));
      stage = 'live ' + name + ' changes';
      const paths = repository.changedPaths(live.commit, head);
      decision[name] = affectedComponents(oldGraphs.get(live.commit), current, paths)[name];
    }
    return {
      ...(decision.platform ? full() : decision),
      reason: 'verified live ' + env.DELIVERY_ENV + ' changes',
    };
  } catch (error) {
    const status =
      Number.isInteger(error?.status) && error.status >= 100 && error.status <= 599
        ? ' (HTTP ' + error.status + ')'
        : '';
    console.warn('Delivery verification failed at ' + stage + status + '; full delivery selected');
    return { ...full(), reason: 'prior delivery or live changes could not be verified' };
  }
}

function output(decision, env) {
  const values = {
    platform: decision.platform,
    desk: decision.desk,
    assistant: decision.assistant,
    none: !decision.platform && !decision.desk && !decision.assistant,
  };
  if (!env.GITHUB_OUTPUT) throw new Error('Missing Actions output file');
  appendFileSync(
    env.GITHUB_OUTPUT,
    Object.entries(values)
      .map(([name, value]) => name + '=' + value)
      .join('\n') + '\n',
  );
  const message = 'Delivery plan: ' + JSON.stringify(values) + '. ' + decision.reason;
  console.log(message);
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, message + '\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  output(await plan(), process.env);
}
