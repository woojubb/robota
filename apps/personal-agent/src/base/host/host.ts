/**
 * What the personal agent needs from the machine it runs on, declared here so that a feature asks for
 * a folder, a file or a digest and never reaches for the file system itself. The Node implementation
 * lives beside it; a test can hand in another.
 */

import type { TRefuse } from '../kernel/refused.js';

/** The words of a lock that could not be taken. */
export interface ILockWording {
  /** What the person is told when another agent holds the lock for the whole wait. */
  readonly busy: string;
  /** What the person is told when the lock cannot be made at all. */
  readonly unavailable: string;
}

/** Lets that much time pass. */
export type TSleep = (ms: number) => Promise<void>;

/**
 * Lets the time pass that a piece of work may take, and never rejects. The signal says that the work ended
 * and nothing waits for it any more.
 */
export type TWait = (ms: number, over: AbortSignal) => Promise<void>;

/** A lock this agent holds until it lets go of it. */
export interface IHeldLock {
  release(): void;
}

/** What is known of a file or folder without reading it. */
export interface IFileFacts {
  readonly kind: 'file' | 'folder' | 'other';
  /** Nobody but the owner can read or change it, and the owner is this user. */
  readonly ownerOnly: boolean;
}

/** One owner-only folder of the state directory and the files in it. Names are plain file names. */
export interface IStateFiles {
  /** The folder's path, for words that tell the person which folder to look at. */
  readonly path: string;
  /** A file's path, for words that tell the person which file to look at. */
  pathOf(name: string): string;
  /**
   * The file's text, or `undefined` when there is no such file. With a limit, anything that is not a
   * regular file, or is larger than the limit in bytes, reads as no file: a pipe or a huge file never
   * stalls the agent.
   */
  read(name: string, limitBytes?: number): string | undefined;
  /**
   * Replace a file whole. It is private to the owner and on the disk when this returns, and a crash
   * leaves the old file or the new one, never a mix. With `retireFolder`, a folder that stands in the
   * file's place is first moved aside instead of failing the write.
   */
  write(name: string, text: string, options?: { readonly retireFolder?: boolean }): void;
  /**
   * Make a file only if there is none: true when it was made, false when one was already there. The
   * file is whole and on the disk when this returns, and never replaces another.
   */
  create(name: string, text: string): boolean;
  /** Add text to the end of a file, creating it; on the disk when this returns. */
  append(name: string, text: string): void;
  /** Remove a file; nothing happens when there is none. */
  remove(name: string): void;
  /** The names of the files in the folder. */
  list(): readonly string[];
  /** Keep a second copy of a file beside it under another name. */
  copy(from: string, to: string): void;
  /**
   * A folder inside this one. Made at once and tightened to owner-only, or with `lazy` only when
   * something is first written to it: until then it reads as empty, and one that exists is left as it is.
   */
  folder(name: string, options?: { readonly lazy?: boolean }): IStateFiles;
  /** Make the folder now, owner-only, with its parents flushed; a folder that is there is left as it is. */
  ensure(): void;
  /** Whether a file or folder of that name is there. */
  exists(name: string): boolean;
  /**
   * What a name is, or `undefined` when there is none; without a name, the folder itself. A link is
   * reported as `other`, unless `follow` asks for what it points to.
   */
  inspect(name?: string, options?: { readonly follow?: boolean }): IFileFacts | undefined;
  /** Throws, with the system's own error, when the owner cannot write in this folder. */
  checkWritable(): void;
  /** Remove a name and everything under it; nothing happens when there is none. */
  removeTree(name: string): void;
  /**
   * The folder this one stands in, as its real place on the disk, and the name it has there: for the
   * markers and locks that must live beside a folder and not inside it.
   */
  neighbours(): { readonly files: IStateFiles; readonly name: string };
  /** Give a file another name; the folder is flushed, so the new name is what a crash leaves. */
  rename(from: string, to: string): void;
  /** Write a file that is there to the disk again, and the folder; without a name, only the folder. */
  flush(name?: string): void;
  /** Remove a folder when it holds nothing; one that is absent or not empty is left alone. */
  removeEmptyFolder(name: string): void;
  /** Move a folder that stands where a file belongs aside under a name that says it is damaged. */
  retireFolder(name: string): void;
  /**
   * Hold the folder's lock of that name and run the work, waiting a bounded time for another holder.
   * Whoever asks gives the refusal that its own flow expects when the lock stays busy or cannot be made.
   */
  lock(name: string, subject: string, refuse: TRefuse): <T>(work: () => Promise<T>) => Promise<T>;
  /** The same lock with its own words and its own number of tries (50 ms apart). */
  lockWith(
    name: string,
    options: ILockWording & { readonly refuse: TRefuse; readonly attempts: number },
  ): <T>(work: () => Promise<T>) => Promise<T>;
  /**
   * Take the lock of that name if nobody holds it, without waiting. An agent holds a lock for as long as
   * it runs and the system lets it go when the agent ends, however it ends: so a lock that an agent holds,
   * or may hold on another machine, is never taken, and one left by an agent that has ended is taken at once.
   */
  tryLock(name: string, refuse: TRefuse): IHeldLock | undefined;
  /** Write the folder's locks, as they stand, to the disk: a power cut then leaves a held one standing. */
  flushLocks(): void;
  /** The names of the locks that stand in this folder, whoever holds them or left them. */
  locks(): readonly string[];
  /** Whether the lock of that name was left by an agent that has ended. */
  lockWasLeft(name: string): boolean;
  /**
   * Remove a lock that was left by an agent that has ended; nothing happens when there is none. One that
   * an agent holds, or may hold on another machine, is refused.
   */
  removeLock(name: string, refuse: TRefuse): void;
}

/** The SHA-256 of a text, as lowercase hexadecimal. */
export type TDigest = (text: string) => string;

/** The network the host lends: what a notification is sent through. */
export interface IWebhookRequest {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
  /** The whole exchange, answer included, is given up after this long. */
  readonly timeoutMs: number;
}

/** The status of the answer, or why the destination was not reached; the words name no address. */
export type TWebhookAnswer = { readonly status: number } | { readonly refused: string };

/** What the host lends for the network: its outbound-request policy and its way to send. */
export interface IWebhookTransport {
  /** Why this destination may not be reached, or `undefined` when it may. Words name no address. */
  admit(url: URL): Promise<string | undefined>;
  /**
   * One request to the address, which is judged by the same policy again, with no redirect followed. It
   * throws when the destination cannot be reached or does not answer in time.
   */
  post(request: IWebhookRequest): Promise<TWebhookAnswer>;
}

export interface IHost {
  /** An owner-only folder inside the state directory, made at once. */
  files(...segments: readonly string[]): IStateFiles;
  /** The same folder, made only when something is first written to it, and left as it is. */
  lazyFiles(...segments: readonly string[]): IStateFiles;
  readonly digest: TDigest;
}
