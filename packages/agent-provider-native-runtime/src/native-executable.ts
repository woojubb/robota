import { createHash } from 'node:crypto';
import { createReadStream, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

import { refusal } from './refusal.js';

/**
 * The one SDK release and native executable this provider is qualified against. The checksums are
 * copied from that release's manifest and kept here, so a manifest and executable replaced together
 * in an installed tree still fail verification.
 */
export const PINNED_NATIVE_RUNTIME = Object.freeze({
  sdkPackage: '@anthropic-ai/claude-agent-sdk',
  sdkVersion: '0.3.329',
  executableVersion: '2.1.329',
  checksums: Object.freeze({
    'darwin-arm64': '8c1729568b19cdadedd0a978bf692f9f279ef554c8a333c4e132b94fd8725550',
    'darwin-x64': '681ae87ba919ea16761d522ca25afa4639914bda6d5cf89a6ac4898406856db1',
    'linux-arm64': '8489e2c7ba7846b4681b84e559fed4ed5bb265e129e21dc9de9e322157fb2bea',
    'linux-x64': '30e2724e2aecb1bf5dc9f3130901afb71c5fa229051c190a6d7ad9aff6378d6d',
    'linux-arm64-musl': '9fbb58c26c2589620d365e6c6d495137854e4dcff30d9f6c732cd355cae4618c',
    'linux-x64-musl': '1ad6247ddadb174a78ce065483d860e4287f60710eabeb60ccde8b125dc8ee2f',
    'win32-x64': '527162bb4578e3dc36319fa913a530d5dc1f752115a6a4fd139981702bf282d0',
    'win32-arm64': '47b8754be516a17d942a027e27659148c35196b2e56acbce6e03a68581857c88',
  } as Record<string, string>),
});

/** A file's identity at verification time; any change before launch means it is not the file hashed. */
interface IFileIdentity {
  readonly dev: number;
  readonly ino: number;
  readonly size: number;
  readonly mtimeMs: number;
}

export interface IVerifiedExecutable {
  readonly path: string;
  readonly sha256: string;
  readonly version: string;
  readonly platform: string;
  readonly identity: IFileIdentity;
}

export interface IExecutablePin {
  readonly version: string;
  readonly sha256: string;
}

function identityOf(path: string): IFileIdentity {
  const stat = lstatSync(path);
  if (!stat.isFile()) throw new Error(`${path} is not a regular file`);
  return { dev: stat.dev, ino: stat.ino, size: stat.size, mtimeMs: stat.mtimeMs };
}

function sameIdentity(left: IFileIdentity, right: IFileIdentity): boolean {
  return (
    left.dev === right.dev &&
    left.ino === right.ino &&
    left.size === right.size &&
    left.mtimeMs === right.mtimeMs
  );
}

async function sha256Of(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

/** The manifest key of this machine: the platform, the architecture and, on Linux, the C library. */
export function nativePlatformKey(): string {
  const base = `${process.platform}-${process.arch}`;
  if (process.platform !== 'linux') return base;
  const report = process.report.getReport() as { header?: { glibcVersionRuntime?: string } };
  return report.header?.glibcVersionRuntime === undefined ? `${base}-musl` : base;
}

/**
 * Hash `path` and accept it only when it is a regular file with the pinned checksum. The identity
 * captured with the hash lets the launch refuse a file swapped after verification.
 */
export async function verifyExecutable(
  provider: string,
  path: string,
  pin: IExecutablePin,
  platform: string,
): Promise<IVerifiedExecutable> {
  let real: string;
  let before: IFileIdentity;
  try {
    real = realpathSync(path);
    before = identityOf(real);
  } catch (error) {
    throw refusal(provider, `the native executable is unavailable (${(error as Error).message})`);
  }
  const sha256 = await sha256Of(real);
  const after = identityOf(real);
  if (!sameIdentity(before, after))
    throw refusal(provider, 'the native executable changed while it was verified');
  if (sha256 !== pin.sha256)
    throw refusal(
      provider,
      `the native executable does not match the pinned ${pin.version} checksum`,
    );
  return { path: real, sha256, version: pin.version, platform, identity: after };
}

/** Refuse a launch when the verified file is no longer the one at its path. */
export function assertExecutableUnchanged(provider: string, executable: IVerifiedExecutable): void {
  let current: IFileIdentity;
  try {
    current = identityOf(executable.path);
  } catch {
    throw refusal(provider, 'the verified native executable is gone');
  }
  if (!sameIdentity(current, executable.identity))
    throw refusal(provider, 'the native executable changed after it was verified');
}

interface ISdkManifest {
  version?: unknown;
  platforms?: Record<string, { binary?: unknown; checksum?: unknown } | undefined>;
}

const verified = new Map<string, Promise<IVerifiedExecutable>>();

/**
 * Locate the pinned SDK's executable for this machine and verify it. The installed SDK must be the
 * pinned release, its manifest must name the pinned executable version and checksum, and the file
 * must hash to the checksum kept in this package. The result is cached per process.
 */
export function resolvePinnedExecutable(provider: string): Promise<IVerifiedExecutable> {
  const platform = nativePlatformKey();
  const cached = verified.get(platform);
  if (cached) return cached;
  const pending = locateAndVerify(provider, platform);
  verified.set(platform, pending);
  pending.catch(() => verified.delete(platform));
  return pending;
}

async function locateAndVerify(provider: string, platform: string): Promise<IVerifiedExecutable> {
  const sha256 = PINNED_NATIVE_RUNTIME.checksums[platform];
  if (sha256 === undefined)
    throw refusal(provider, `no pinned native executable exists for ${platform}`);
  const requireHere = createRequire(import.meta.url);
  let sdkManifestPath: string;
  try {
    // The SDK exports no `package.json`; its entry module sits at the package root.
    sdkManifestPath = join(
      dirname(requireHere.resolve(PINNED_NATIVE_RUNTIME.sdkPackage)),
      'package.json',
    );
  } catch {
    throw refusal(provider, 'the pinned native SDK is not installed');
  }
  const sdkPackage = JSON.parse(readFileSync(sdkManifestPath, 'utf8')) as {
    name?: unknown;
    version?: unknown;
  };
  if (
    sdkPackage.name !== PINNED_NATIVE_RUNTIME.sdkPackage ||
    sdkPackage.version !== PINNED_NATIVE_RUNTIME.sdkVersion
  )
    throw refusal(
      provider,
      `the installed native SDK is not the pinned ${PINNED_NATIVE_RUNTIME.sdkVersion}`,
    );
  const manifest = JSON.parse(
    readFileSync(join(dirname(sdkManifestPath), 'manifest.json'), 'utf8'),
  ) as ISdkManifest;
  const entry = manifest.platforms?.[platform];
  if (
    manifest.version !== PINNED_NATIVE_RUNTIME.executableVersion ||
    entry === undefined ||
    entry.checksum !== sha256 ||
    typeof entry.binary !== 'string' ||
    !/^[A-Za-z0-9._-]+$/u.test(entry.binary)
  )
    throw refusal(provider, 'the native SDK manifest does not name the pinned executable');
  let platformManifestPath: string;
  try {
    platformManifestPath = createRequire(sdkManifestPath).resolve(
      `${PINNED_NATIVE_RUNTIME.sdkPackage}-${platform}/package.json`,
    );
  } catch {
    throw refusal(provider, `the native executable for ${platform} is not installed`);
  }
  return verifyExecutable(
    provider,
    join(dirname(platformManifestPath), entry.binary),
    { version: PINNED_NATIVE_RUNTIME.executableVersion, sha256 },
    platform,
  );
}
