/**
 * Taking the data object back to an earlier time. The runtime keeps a log of the last thirty days of it
 * and restores it whole, when the object next starts; nothing restores a part.
 */
import { DomainError, KeyAuthenticator } from '@robota-sdk/agent-platform';

export const RECOVERY_PATH = '/v1/data/recovery';
const WINDOW_MS = 30 * 86_400_000;
/**
 * The log has no mark yet for a moment just past, and asked for one the runtime restores nothing and says
 * so to nobody.
 */
const UNMARKED_MS = 60_000;

/** What the runtime offers inside a SQLite-backed object. */
export interface IRestorableStorage {
  getBookmarkForTime(time: Date): Promise<string>;
  /** Resolves to the bookmark that takes the restore back. */
  onNextSessionRestoreBookmark(bookmark: string): Promise<string>;
}

/** The data object, as the route reaches it. */
export interface IRestorable {
  /** Prepares the restore for the object's next start and resolves to the bookmark that undoes it. */
  restoreTo(to: string): Promise<string>;
  /** Starts the object anew, which fails whatever call it is answering, this one included. */
  restart(): Promise<void>;
}

const TIME = /^\d{4}-\d{2}-\d{2}T[\d:.]+(?:Z|[+-]\d{2}:\d{2})$/;
const BOOKMARK = /^[0-9a-f]+(?:-[0-9a-f]+){3}$/;

export async function restoreStorage(storage: IRestorableStorage, to: string): Promise<string> {
  const bookmark = TIME.test(to) ? await storage.getBookmarkForTime(new Date(to)) : to;
  return storage.onNextSessionRestoreBookmark(bookmark);
}

function checkTarget(to: unknown, earliest: number, latest: number): string {
  if (typeof to === 'string' && BOOKMARK.test(to)) return to;
  const time = typeof to === 'string' && TIME.test(to) ? Date.parse(to) : Number.NaN;
  if (Number.isNaN(time))
    throw new DomainError(
      'invalid_request',
      'to: a time with its zone, such as 2026-01-31T08:00:00Z, or the bookmark a restore answered',
    );
  if (time < earliest || time > latest)
    throw new DomainError(
      'invalid_request',
      `to: between ${new Date(earliest).toISOString()} and ${new Date(latest).toISOString()}, a minute ago`,
    );
  return to as string;
}

/**
 * The operator's route. Reading it says which times can be restored. Restoring needs a sentence that
 * repeats the environment and the time, which the refusal without it spells out, so a command meant for
 * another environment or another time changes nothing. Only an operator token opens it: an admin's
 * account is part of what is taken back.
 */
export async function answerRecovery(
  request: Request,
  options: {
    environment: string | undefined;
    operatorTokens: readonly string[];
    data: IRestorable;
    defer: (work: Promise<unknown>) => void;
    log: (line: Record<string, unknown>) => void;
  },
): Promise<Response> {
  const { environment, data } = options;
  const keys = new KeyAuthenticator({ resolveKey: async () => undefined }, options.operatorTokens);
  if ((await keys.authenticate(request)).kind !== 'operator')
    throw new DomainError('unauthenticated', 'A credential is required');
  if (!environment) throw new DomainError('invalid_request', 'ENVIRONMENT is not set here');
  const latest = Date.now() - UNMARKED_MS;
  const earliest = Date.now() - WINDOW_MS;
  if (request.method === 'GET')
    return Response.json({
      environment,
      earliest: new Date(earliest).toISOString(),
      latest: new Date(latest).toISOString(),
    });
  if (request.method !== 'POST') throw new DomainError('not_found', 'Unknown route');
  const body = (await request.json().catch(() => undefined)) as
    { to?: unknown; confirm?: unknown } | null | undefined;
  const to = checkTarget(body?.to, earliest, latest);
  const sentence = `restore ${environment} to ${to}`;
  if (body?.confirm !== sentence)
    throw new DomainError(
      'invalid_request',
      `confirm: this takes back everything since then; send exactly "${sentence}"`,
    );
  let undo: string;
  try {
    undo = await data.restoreTo(to);
  } catch (error) {
    throw new DomainError(
      'invalid_request',
      `This cannot be restored: ${error instanceof Error ? error.message : 'unknown error'}`,
    );
  }
  // Logged too, so the way back is not lost with an answer that does not arrive.
  options.log({ signal: 'platform.restore', to, undo });
  // Only now, with the answer in hand: the restart ends every call the object is answering.
  options.defer(data.restart().catch(() => undefined));
  return Response.json({ environment, to, undo }, { status: 202 });
}
