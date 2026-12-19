// What a delivery looks at before it takes the hostname.
import { schemaOfHealth } from '@robota-sdk/service-kit/delivery';

const SECRETS = ['PLATFORM_KEY', 'SESSION_SECRET', 'PUSH_PRIVATE_KEY'];

/**
 * The schema the live objects hold, out of a health answer; `undefined` when it is not the assistant's. Only the
 * assistant counts who is late: until the opening the visitor service answers here, with a store of its own.
 */
export const liveSchema = (health) =>
  Number.isInteger(health?.late) ? schemaOfHealth(health) : undefined;

/** The secrets a Worker lacks, out of what `wrangler secret list` printed. */
export function missingSecrets(listed, checked) {
  const names = JSON.parse(listed).map(({ name }) => name);
  return [...SECRETS, ...(checked ? ['CHECK_TOKEN'] : [])].filter((name) => !names.includes(name));
}
