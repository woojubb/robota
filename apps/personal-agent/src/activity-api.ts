import type { TPersonalApi } from './personal-api.js';
import type { createUnitActivity } from './unit-activity.js';

/** Hold an admission across the entire API call, including asynchronous persistence. */
export function withActivityAdmission(
  api: TPersonalApi,
  activity: Pick<ReturnType<typeof createUnitActivity>, 'enter'>,
): TPersonalApi {
  return (request) => {
    const release = activity.enter();
    if (release === undefined) {
      return Promise.resolve({
        status: 503,
        body: { error: 'The agent is temporarily unavailable' },
      });
    }
    try {
      return api(request).finally(release);
    } catch (error) {
      release();
      throw error;
    }
  };
}
