const PROJECT_ID = /^p_[a-z0-9]{16}$/u;
const DAY = /^\d{4}-\d{2}-\d{2}$/u;
const REQUEST_TIMEOUT_MS = 30_000;
const NEW_LIMIT = 50_000;

const natural = (value) => Number.isSafeInteger(value) && value >= 0;

/** Read the identity and allowance of the project authenticated by the delivery key. */
export async function readDeliveryUsage(api, key) {
  const response = await fetch(`${api}/v1/usage`, {
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    headers: { authorization: `Bearer ${key}` },
  });
  if (!response.ok) throw new Error(`Delivery project usage read answered ${response.status}`);
  const usage = (await response.json()) ?? {};
  const units = usage.capabilities?.['agent.run@1']?.units ?? 0;
  if (
    !PROJECT_ID.test(usage.projectId) ||
    !DAY.test(usage.day) ||
    !natural(usage.dailyUnitLimit) ||
    !natural(units)
  )
    throw new Error('Delivery project usage has an invalid identity or allowance');
  return {
    projectId: usage.projectId,
    day: usage.day,
    dailyUnitLimit: usage.dailyUnitLimit,
    units,
  };
}

/** Wait for the data object to adopt the newly deployed code before spending on the live run. */
export async function waitForDeliveryLimit(
  api,
  key,
  before,
  {
    read = readDeliveryUsage,
    pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    attempts = 12,
  } = {},
) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    let current;
    try {
      current = await read(api, key);
    } catch {
      if (attempt + 1 === attempts)
        throw new Error('Delivery project usage remained unavailable before the live run');
      await pause(5_000);
      continue;
    }
    if (current.projectId !== before.projectId)
      throw new Error('Delivery key changed project identity during deployment');
    if (current.day === before.day && current.units < before.units)
      throw new Error('Delivery project usage moved backwards during deployment');
    if (current.dailyUnitLimit === NEW_LIMIT) return current;
    if (current.dailyUnitLimit !== before.dailyUnitLimit)
      throw new Error('Delivery project allowance changed unexpectedly during deployment');
    if (attempt + 1 < attempts) await pause(5_000);
  }
  throw new Error('Delivery project allowance did not reach 50000 before the live run');
}
