/**
 * What the personal agent needs from the machine it runs on, declared here so that a feature asks for
 * a folder, a file or a digest and never reaches for the file system itself. The Node implementation
 * lives beside it; a test can hand in another.
 */

/** One owner-only folder of the state directory and the files in it. Names are plain file names. A folder that already existed is made owner-only too. */
export interface IStateFiles {
  /** The folder's path, for words that tell the person which folder to look at. */
  readonly path: string;
  /** The file's text, or `undefined` when there is no such file. */
  read(name: string): string | undefined;
  /**
   * Replace a file whole. It is private to the owner and on the disk when this returns, and a crash
   * leaves the old file or the new one, never a mix.
   */
  write(name: string, text: string): void;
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

export interface IHost {
  /** An owner-only folder inside the state directory, created on first use. */
  files(...segments: readonly string[]): IStateFiles;
  /** The SHA-256 of a text, as lowercase hexadecimal. */
  digest(text: string): string;
}
