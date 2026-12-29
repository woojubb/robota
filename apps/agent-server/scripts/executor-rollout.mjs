// A delivery may reach an old executor while Cloudflare replaces containers one at a time. The run
// check is proof of the delivered executor only after no old instance can still accept a dispatch.
// Four sequential drains of up to 15 minutes and two minutes for readiness to propagate.
const DRAIN_TIMEOUT_MS = (4 * 15 + 2) * 60_000;
const POLL_MS = 5_000;

export function executorApplication(applications, environment) {
  const name = `robota-agent-server-executor${environment === 'staging' ? '-staging' : ''}`;
  const application = applications.find((item) => item.name === name);
  if (
    !application ||
    !application.id ||
    !application.image ||
    !Number.isInteger(application.version)
  )
    throw new Error(`${environment}: cannot identify the executor container application`);
  return application;
}

export function deliveredVersion(deployments, commit) {
  const latest = deployments.at(-1);
  if (
    latest?.annotations?.['workers/message'] !== `commit ${commit}` ||
    latest.versions?.length !== 1
  )
    throw new Error(`The latest Worker deployment does not name commit ${commit}`);
  const version = latest.versions[0];
  if (version.percentage !== 100 || typeof version.version_id !== 'string')
    throw new Error(`Worker deployment of ${commit} is not at 100%`);
  return version.version_id;
}

export async function readExecutorAttestation(api) {
  try {
    const response = await fetch(`${api}/readyz/executors`, {
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) return undefined;
    const body = await response.json();
    if (typeof body?.version !== 'string' || !/^[0-9a-f]{64}$/.test(body.configuration))
      return undefined;
    if (typeof body.ready !== 'boolean') return undefined;
    return body;
  } catch {
    return undefined;
  }
}

// Only log the fields we validated, never the full response from a credentialed endpoint.
export function capacityMeasurements(body, version) {
  const names = ['executor-2', 'executor-3'];
  if (
    !version ||
    body?.version !== version ||
    body.verified !== names.length ||
    !Number.isSafeInteger(body.databaseBytes) ||
    body.databaseBytes <= 0 ||
    !Array.isArray(body.executors) ||
    body.executors.length !== names.length
  )
    throw new Error('Incomplete capacity evidence');
  const executors = names.map((name, i) => {
    const sample = body.executors[i];
    if (
      sample?.name !== name ||
      !['stopped', 'fresh'].includes(sample.before) ||
      sample.after !== 'fresh' ||
      !Number.isSafeInteger(sample.elapsedMs) ||
      sample.elapsedMs < 0
    )
      throw new Error('Invalid executor capacity evidence');
    return { name, before: sample.before, after: sample.after, elapsedMs: sample.elapsedMs };
  });
  return { signal: 'platform.capacity', databaseBytes: body.databaseBytes, executors };
}

/** Waits only for a changed image or configuration. Returns whether a new executor must pass a run. */
export async function waitForExecutorRollout({
  environment,
  before,
  after,
  beforeAttestation,
  version,
  attestation,
  instances,
  now = Date.now,
  pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  timeoutMs = DRAIN_TIMEOUT_MS,
  pollMs = POLL_MS,
}) {
  const imageChanged =
    before.id !== after.id || before.image !== after.image || before.version !== after.version;
  const deadline = now() + timeoutMs;
  let pending = 'no attestation yet';
  let announced = false;
  while (true) {
    const current = await attestation();
    const workerCurrent = current?.version === version;
    // An older Worker has no attestation endpoint. Its configuration is unknown and must be checked.
    const configChanged =
      !beforeAttestation || beforeAttestation.configuration !== current?.configuration;
    if (workerCurrent && current.ready === true && !imageChanged && !configChanged) return false;
    if (!announced) {
      console.log(`${environment}: waiting for the delivered executor image and configuration`);
      announced = true;
    }
    const workerReady = workerCurrent && current.ready === true;
    let imageReady = true;
    if (imageChanged) {
      const running = await instances(after.id);
      if (!Array.isArray(running))
        throw new Error(`${environment}: executor instances were not listed`);
      const old = running.filter(
        (instance) =>
          instance.version !== after.version &&
          !['inactive', 'stopped', 'failed'].includes(instance.state),
      );
      imageReady = old.length === 0;
      pending = old.length
        ? `${old.length} old container instance(s): ${old.map((item) => `${item.name} (${item.state}, version ${item.version})`).join(', ')}`
        : 'Worker or container configuration has not attested readiness';
    } else pending = 'Worker or container configuration has not attested readiness';
    if (workerReady && imageReady) return true;
    if (now() >= deadline)
      throw new Error(
        `${environment}: executor rollout did not finish in ${timeoutMs / 60_000} minutes (${pending})`,
      );
    await pause(pollMs);
  }
}
