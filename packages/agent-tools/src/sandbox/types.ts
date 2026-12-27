export interface ISandboxRunOptions {
  sessionId?: string;
  timeoutMs?: number;
  workingDirectory?: string;
}

export interface ISandboxRunResult {
  stdout: string;
  stderr?: string;
  exitCode: number;
}

export interface IWorkspaceManifestFileEntry {
  type: 'file';
  content: string;
  encoding?: 'utf8';
}

export interface IWorkspaceManifestDirectoryEntry {
  type: 'dir';
}

export interface IWorkspaceManifestLocalFileEntry {
  type: 'localFile';
  src: string;
}

export interface IWorkspaceManifestLocalDirectoryEntry {
  type: 'localDir';
  src: string;
}

export interface IWorkspaceManifestGitRepositoryEntry {
  type: 'gitRepo';
  url: string;
  ref?: string;
  shallow?: boolean;
}

export interface IWorkspaceManifestS3MountEntry {
  type: 's3Mount';
  bucket: string;
  prefix?: string;
  region: string;
}

export interface IWorkspaceManifestGcsMountEntry {
  type: 'gcsMount';
  bucket: string;
  prefix?: string;
}

export interface IWorkspaceManifestR2MountEntry {
  type: 'r2Mount';
  bucket: string;
  accountId: string;
  prefix?: string;
}

export interface IWorkspaceManifestAzureBlobMountEntry {
  type: 'azureBlobMount';
  container: string;
  account: string;
  prefix?: string;
}

export type TWorkspaceManifestEntry =
  | IWorkspaceManifestFileEntry
  | IWorkspaceManifestDirectoryEntry
  | IWorkspaceManifestLocalFileEntry
  | IWorkspaceManifestLocalDirectoryEntry
  | IWorkspaceManifestGitRepositoryEntry
  | IWorkspaceManifestS3MountEntry
  | IWorkspaceManifestGcsMountEntry
  | IWorkspaceManifestR2MountEntry
  | IWorkspaceManifestAzureBlobMountEntry;

export interface IWorkspaceManifestPermissions {
  read?: string[];
  write?: string[];
}

export interface IWorkspaceManifest {
  entries: Record<string, TWorkspaceManifestEntry>;
  environment?: Record<string, string>;
  permissions?: IWorkspaceManifestPermissions;
}

/** One name inside a host directory, as a manifest's `localDir` copy needs to tell it. */
export interface IWorkspaceHostDirectoryEntry {
  readonly name: string;
  /** Only a `file` is copied and only a `directory` is entered; anything else (a link, a socket) is skipped. */
  readonly kind: 'file' | 'directory' | 'other';
}

/**
 * The host's files, as the applicator reads them for a `localFile` or `localDir` entry. The library
 * has no host of its own: a manifest that names no local entry applies without one, and a local
 * entry is refused when none is given.
 */
export interface IWorkspaceHostFiles {
  /**
   * The absolute host path of an entry's `src`. The host resolves it because only the host knows its
   * own path rules: on POSIX `C:/x` is a relative name, on Windows it is absolute.
   */
  resolve(src: string): string;
  /** The file's text; `path` is an absolute host path. */
  readText(path: string): Promise<string>;
  /** The names in a directory; `path` is an absolute host path. */
  readDirectory(path: string): Promise<readonly IWorkspaceHostDirectoryEntry[]>;
}

export interface IWorkspaceManifestApplyOptions {
  targetRoot?: string;
  /** Reads the host for `localFile` and `localDir` entries. Absent, such an entry is refused. */
  hostFiles?: IWorkspaceHostFiles;
}

export type TWorkspaceManifestApplyStatus = 'applied' | 'unsupported';

export interface IWorkspaceManifestAppliedEntry {
  path: string;
  type: TWorkspaceManifestEntry['type'];
  status: TWorkspaceManifestApplyStatus;
  message?: string;
}

export interface IWorkspaceManifestApplyResult {
  entries: IWorkspaceManifestAppliedEntry[];
}

/**
 * How a sandbox's filesystem relates to the host's.
 *
 * - `shared` — OS-level confinement of commands over the host filesystem (Seatbelt, bubblewrap).
 *   File tools stay on the host, bounded by the path guard and the permission rules.
 * - `separate` — a remote or VM filesystem (E2B, in-memory). EVERY file tool must route through the
 *   sandbox, or a search would read one filesystem while an edit writes another.
 */
export type TSandboxFilesystem = 'shared' | 'separate';

/** A process to start: the executable, its arguments, and where it runs. */
export interface ICommandInvocation {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  /** Session that owns this invocation, even when it shares the shell tool with another session. */
  readonly sessionId?: string;
  /** Data handed to the process on descriptors 3, 4, …, each written whole and then closed. */
  readonly inputDescriptors?: readonly Uint8Array[];
  /**
   * Runs once the process has exited, with what it printed; a returned note is appended to the
   * command's output.
   */
  readonly afterExit?: (output: string) => string | undefined;
}

export interface ISandboxClient {
  /** Absent means `separate`: a client that says nothing has a filesystem of its own. */
  readonly filesystem?: TSandboxFilesystem;
  /**
   * A `shared` client that confines a host process in place: the shell tool starts the returned
   * invocation itself, so timeouts, cancellation, output limits and process-group kill stay the
   * tool's. Returning the invocation unchanged runs the command unconfined.
   */
  wrapCommand?(invocation: ICommandInvocation, shellCommand: string): ICommandInvocation;
  /**
   * Whether this client confines `shellCommand` and its settings let a confined command run without
   * a prompt. The permission gate still refuses or asks first for deny rules, ask rules and the
   * never-auto set.
   */
  autoApproves?(shellCommand: string): boolean;
  /** Release the resources of one session after its commands have drained. */
  releaseSession?(sessionId: string): void;
  /**
   * What the `Shell` and `Bash` descriptions say while this client confines commands, read at each
   * model request so a settings change reaches the next one. Undefined when it confines nothing, and
   * absent for a client that does not confine commands in place: its description stays as it is.
   */
  describeConfinement?(): string | undefined;
  run(command: string, options?: ISandboxRunOptions): Promise<ISandboxRunResult>;
  readFile(path: string): Promise<string>;
  writeFile(path: string, content: string): Promise<void>;
  applyManifest?(
    manifest: IWorkspaceManifest,
    options?: IWorkspaceManifestApplyOptions,
  ): Promise<IWorkspaceManifestApplyResult>;
  /** Return a provider-owned resumable workspace reference. */
  snapshot?(): Promise<string>;
  /** Hydrate this client from a provider-owned workspace reference. */
  restore?(snapshotId: string): Promise<void>;
}

export interface ISandboxToolOptions {
  sandboxClient?: ISandboxClient;
  /** Abort a host file read between bounded chunks. */
  signal?: AbortSignal;
  /**
   * The tool's working-directory root on the host (non-sandbox) path. REQUIRED.
   *
   * For the tools that read and enumerate — `Read`/`Write`/`Edit` and `Glob`/`Grep` —
   * this is a CONTAINMENT boundary: access outside it is refused, decided on canonical (symlink-
   * resolved) paths. For `Shell`/`Bash` it is the DEFAULT working directory and deliberately not a
   * boundary — a cwd guard on arbitrary command execution is undone by the first `cd` (see the
   * shell-tool file header).
   *
   * It is required because an optional one is a convention each caller may or may not follow, and a
   * boundary nobody is obliged to supply is not a boundary. Callers that genuinely mean "this
   * process's directory" say `process.cwd()` where a reader can see it.
   */
  cwd: string;
}
