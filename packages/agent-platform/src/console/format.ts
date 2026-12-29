/** Words for numbers, times and states. Nothing here touches the page. */
import { PlatformApiError } from '../client/client.js';
import type {
  IProjectView,
  IUsageView,
  TErrorCode,
  TRunErrorCode,
  TRunStatus,
} from '../contracts/index.js';

const DATE = new Intl.DateTimeFormat('en', {
  dateStyle: 'medium',
  timeStyle: 'short',
  hourCycle: 'h23',
});
const TIME = new Intl.DateTimeFormat('en', { timeStyle: 'short', hourCycle: 'h23' });
/** An instant in the reader's own zone, in the language of the page. */
export const dateTime = (iso: string): string => DATE.format(new Date(iso));
export const timeOfDay = (iso: string): string => TIME.format(new Date(iso));

/** A field's name as words: `promptTokens` is `prompt tokens`. */
export const asWords = (name: string): string =>
  name.replace(/[A-Z]/g, (letter) => ` ${letter.toLowerCase()}`);

export const shellQuote = (text: string): string => `'${text.replaceAll("'", "'\\''")}'`;

export const count = (value: number, unit: string): string =>
  `${value.toLocaleString('en-US')} ${unit}${value === 1 ? '' : 's'}`;

/** Preserve provider millionths and exact supply lines without converting scaled totals to floats. */
export function dollars(units: number | string, unit: 'cents' | 'micros' | 'picos'): string {
  const places = { cents: 2, micros: 6, picos: 12 }[unit];
  const digits = String(units).padStart(places + 1, '0');
  const whole = BigInt(digits.slice(0, -places)).toLocaleString('en-US');
  const fraction = digits.slice(-places);
  const shown = unit === 'picos' ? fraction.replace(/0+$/u, '').padEnd(2, '0') : fraction;
  return `$${whole}.${shown}`;
}

export function duration(ms: number): string {
  if (ms < 1_000) return `${Math.max(0, Math.round(ms))} ms`;
  if (ms < 60_000) return `${(ms / 1_000).toFixed(1)} s`;
  const seconds = Math.round(ms / 1_000);
  const minutes = Math.floor(seconds / 60);
  return minutes < 60
    ? `${minutes} min ${seconds % 60} s`
    : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/** A bound the contract states, in whole minutes. */
export const minutes = (ms: number): string => count(Math.round(ms / 60_000), 'minute');

/** How long until the daily limits reset, at the next 00:00 UTC. */
export function untilReset(now: Date): string {
  const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  const minutes = Math.max(1, Math.ceil((next - now.getTime()) / 60_000));
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

export const effectiveLimits = (project: IProjectView) => project.effectiveLimits ?? project.limits;

/** The runs an account started today, over every capability and project. */
export const runsStarted = (account: NonNullable<IUsageView['account']>): number =>
  Object.values(account.capabilities).reduce((sum, { runs }) => sum + runs, 0);

/**
 * What a project can still use of a capability today, `of` the limit that leaves it the least: its own
 * or its account's. `ended` says why when nothing is left, also by the capacity everyone shares.
 */
export function leftToday(
  { dailyUnitLimit, dailyRunLimit, admitted, capabilities, account, sharedUsedUp }: IUsageView,
  capability: string,
): { units: number; of: number; ended?: string } {
  const own = dailyUnitLimit - ((admitted ?? capabilities)[capability]?.units ?? 0);
  const accountLimit = account?.dailyUnitLimit ?? Infinity;
  const accounts = accountLimit - (account?.capabilities[capability]?.units ?? 0);
  const of = accounts < own ? accountLimit : dailyUnitLimit;
  const ended = sharedUsedUp?.includes(capability)
    ? 'The capacity everyone shares is used up for today.'
    : admitted && runsStarted({ capabilities: admitted }) >= (dailyRunLimit ?? Infinity)
      ? 'The project started all the runs it may today.'
      : account && runsStarted(account) >= (account.dailyRunLimit ?? Infinity)
        ? 'Your account started all the runs it may today.'
        : accounts <= 0
          ? 'Your account used all it may today, over all its projects.'
          : own <= 0
            ? 'The project used all it may today.'
            : undefined;
  return ended ? { units: 0, of, ended } : { units: Math.min(own, accounts), of };
}

export const STATUS_WORDS: Record<TRunStatus, string> = {
  queued: 'Queued',
  running: 'Running',
  requires_action: 'Waiting for you',
  succeeded: 'Succeeded',
  failed: 'Failed',
  cancelled: 'Cancelled',
};

/** Why a run ended without a result, and what its caller can do about it. */
export const RUN_ERRORS: Record<TRunErrorCode, [meaning: string, next: string]> = {
  failed: [
    'The capability started and could not finish.',
    'Read the reason. If it passes with time, start again with a new id.',
  ],
  unavailable: [
    'Nothing could run it: no executor took it, or the one that did has no credential.',
    'Try again later with a new id.',
  ],
  interrupted: [
    'The process that held the run went away. The run is never started twice on its own.',
    'Check what it already did, then start again with a new id.',
  ],
  expired: [
    'The run waited for your answer past the deadline.',
    'Start again with a new id, and answer before the action expires.',
  ],
};

type TCallerError = Exclude<TErrorCode, 'unsupported_command'>;

/** Why a request was refused, with its HTTP status, and what to do. */
export const REQUEST_ERRORS: Partial<
  Record<TCallerError, [status: number, meaning: string, next: string]>
> = {
  invalid_request: [
    400,
    'The body is not what the capability takes.',
    'The message names the field.',
  ],
  unauthenticated: [
    401,
    'The key is missing, wrong or revoked.',
    'Check the Authorization header.',
  ],
  forbidden: [
    403,
    'The credential or project cannot use this operation or option.',
    'Check the required credential. If reason is project_restricted, omit the restricted option. If it is deployment_disabled, the service does not offer that option here.',
  ],
  project_suspended: [
    403,
    'An operator suspended the project.',
    'Ask the people who run this service.',
  ],
  not_found: [404, 'There is no such run in this project.', 'Check the id and the key.'],
  run_conflict: [
    409,
    'The id is retired, the request differs or the action has passed.',
    'Check the pending action before answering again. On a submission or retirement conflict, leave the run untouched.',
  ],
  payload_too_large: [413, 'The body is too large.', 'Send less in one request.'],
  quota_exceeded: [
    429,
    'The project, your account or the capacity everyone shares is at its limit. Nothing was started.',
    'If too many run at once, retry when one has finished. If a limit of the day is reached, retry after 00:00 UTC. A permanent retirement limit needs operator help.',
  ],
  internal: [500, 'Something failed on our side.', 'Repeat the request with the same id.'],
  capability_unavailable: [
    503,
    'Nothing can run the capability right now.',
    'Repeat the request later.',
  ],
};

/** The server's refusal of a used, replaced or expired link, apart from its refusal of a password. */
export const isDeadLink = (error: unknown): boolean =>
  error instanceof PlatformApiError &&
  error.code === 'invalid_request' &&
  error.message.startsWith('This link');
