/** Sends notifications to browsers through the push service each of them chose, when its address is public. */
import {
  browserKeysOf,
  buildPushRequest,
  type IPushDevice,
  type IPushHow,
  type IPushRequest,
} from './request.js';

/**
 * `taken`: the push service has it, which does not say that anybody saw it. `gone`: the browser gave the
 * subscription up. `later`: it may be tried again. `refused`: trying again changes nothing.
 */
export type TPushSaid = 'taken' | 'gone' | 'later' | 'refused';

export interface IPushSender {
  send(device: IPushDevice, message: object, how: IPushHow): Promise<TPushSaid>;
}

const ANSWER_MS = 5_000;
const LONGEST_ENDPOINT = 1_000;
/** Names that lead nowhere public. */
const PRIVATE_ENDINGS = new Set(
  'localhost local localdomain internal intranet private corp home lan arpa test invalid onion'.split(
    ' ',
  ),
);

/** Whether it is https at a public host name, on the usual port and without anything secret in it. */
function isPublic(endpoint: unknown): boolean {
  if (typeof endpoint !== 'string' || endpoint.length > LONGEST_ENDPOINT) return false;
  if (!URL.canParse(endpoint)) return false;
  const url = new URL(endpoint);
  if (url.protocol !== 'https:' || url.port || url.username || url.password) return false;
  const ending = /^(?:[a-z0-9_-]+\.)+([a-z][a-z0-9-]*)$/u.exec(url.hostname)?.[1];
  return ending !== undefined && !PRIVATE_ENDINGS.has(ending);
}

/** Whether notifications can be sent there: what a service checks before it keeps a subscription. */
export const isPushDevice = (device: IPushDevice): boolean =>
  isPublic(device.endpoint) && browserKeysOf(device) !== undefined;

function meaningOf(status: number): TPushSaid {
  if (status >= 200 && status < 300) return 'taken';
  if (status === 404 || status === 410) return 'gone';
  return status === 429 || status >= 500 ? 'later' : 'refused';
}

export function createPushSender(options: {
  /** The pair browsers subscribe with; see `IPushKeys`. */
  publicKey: string;
  privateKey: string;
  /** Who a push service may turn to: an https or mailto address. */
  subject: string;
  fetch?: typeof fetch;
  now?: () => number;
}): IPushSender {
  const { publicKey, privateKey, subject } = options;
  const doFetch = options.fetch ?? ((input, init) => fetch(input, init));
  const now = options.now ?? (() => Date.now());

  async function post({ url, headers, body }: IPushRequest): Promise<TPushSaid> {
    const stop = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const silence = new Promise<TPushSaid>((resolve) => {
      timer = setTimeout(() => {
        resolve('later');
        stop.abort();
      }, ANSWER_MS);
    });
    const init = {
      method: 'POST',
      redirect: 'manual',
      headers,
      body,
      signal: stop.signal,
    } as const;
    const said = doFetch(url, init).then(
      (response) => {
        // What it says is of no use, and an unread body would hold the connection.
        void response.body?.cancel().catch(() => undefined);
        return meaningOf(response.status);
      },
      (): TPushSaid => 'later',
    );
    try {
      return await Promise.race([said, silence]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  return {
    async send(device, message, how) {
      if (!isPushDevice(device)) return 'refused';
      const keys = { publicKey, privateKey };
      const input = { device, message, keys, subject, ...how, now: now() };
      // Keys that are no keys, or too much to say: neither gets better by trying again.
      const request = await buildPushRequest(input).catch(() => undefined);
      return request ? post(request) : 'refused';
    },
  };
}
