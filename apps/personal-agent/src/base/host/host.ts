/**
 * What the personal agent needs from the machine it runs on, declared here so that a feature asks for
 * a folder, a file or a digest and never reaches for the file system itself. The Node implementation
 * lives beside it; a test can hand in another.
 */

/** One owner-only folder of the state directory and the files in it. Names are plain file names. A folder that already existed is made owner-only too. */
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
   * leaves the old file or the new one, never a mix.
   */
  write(name: string, text: string): void;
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
  /** A folder inside this one, owner-only and created on first use. */
  folder(name: string): IStateFiles;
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
  /** An owner-only folder inside the state directory, created on first use. */
  files(...segments: readonly string[]): IStateFiles;
  readonly digest: TDigest;
}
