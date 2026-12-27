import { accessSync, constants, realpathSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, relative, sep } from 'node:path';

import type { IMcpConnectedToolProvenance } from './startup/mcp-client-composition.js';
import type { IMCPResolvedEntry } from '@robota-sdk/agent-mcp';
import type { IMCPStdioAuthority } from '@robota-sdk/agent-mcp/node';

export const COMPUTER_USE_FLAG = '--desktop-computer-use';
export const COMPUTER_USE_SERVER = 'computer-use';
const LAUNCH = [
  '--serve',
  '--bare',
  '--no-session-persistence',
  '--no-memory',
  '--permission-mode',
  'default',
  COMPUTER_USE_FLAG,
] as const;

type TAccess = 'observe' | 'control';
export interface IDesktopSelection {
  readonly path: string;
  readonly identity: string;
  readonly mode: TAccess;
}

// Refuse an unrelated server or an older installation ignoring the observation switch.
export function matchesDesktopSelection(
  selection: IDesktopSelection,
  tools: Iterable<IMcpConnectedToolProvenance>,
): boolean {
  const names = new Set(
    Array.from(tools)
      .filter((tool) => tool.serverId === COMPUTER_USE_SERVER)
      .map((tool) => tool.sourceName),
  );
  return (
    names.has('desktop_snapshot') && names.has('desktop_click') === (selection.mode === 'control')
  );
}

function executable(path: string) {
  if (!isAbsolute(path) || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(path))
    throw new Error('Choose an absolute path to the installed agent-desktop executable.');
  const canonical = realpathSync(path);
  const name = basename(canonical);
  const extension = process.platform === 'win32' ? '.exe' : '';
  if (
    ![
      `agent-desktop${extension}`,
      `agent-desktop-${process.platform}-${process.arch}${extension}`,
    ].includes(name) ||
    /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(canonical)
  )
    throw new Error('Choose the installed agent-desktop executable.');
  accessSync(canonical, constants.X_OK);
  const info = statSync(canonical);
  if (!info.isFile()) throw new Error('Choose an executable file.');
  return {
    path: canonical,
    identity: [info.dev, info.ino, info.size, Math.trunc(info.mtimeMs)].join('-'),
  };
}

/** The native host displays this resolved path, then launches only the mode the person confirms. */
export function prepareDesktopComputerUse(path: string) {
  const selection = executable(path);
  return {
    path: selection.path,
    arguments: (mode: TAccess) => [...LAUNCH, JSON.stringify({ ...selection, mode })],
  };
}

export function parseDesktopComputerUse(argv: readonly string[], value: string): IDesktopSelection {
  if (argv.length !== LAUNCH.length + 1 || LAUNCH.some((arg, i) => arg !== argv[i]))
    throw new Error('Computer Use requires a dedicated desktop session.');
  const selection: unknown = JSON.parse(value);
  if (
    typeof selection !== 'object' ||
    !selection ||
    !('mode' in selection) ||
    (selection.mode !== 'observe' && selection.mode !== 'control') ||
    !('path' in selection) ||
    typeof selection.path !== 'string' ||
    !('identity' in selection) ||
    typeof selection.identity !== 'string'
  )
    throw new Error('Invalid Computer Use selection.');
  return { mode: selection.mode, path: selection.path, identity: selection.identity };
}

/** No PATH search, shell, inherited provider credentials, or command arguments from a workspace. */
export function desktopServer(
  selection: IDesktopSelection,
  workspace: string,
  env: NodeJS.ProcessEnv,
) {
  const command = selection.path;
  const current = executable(command);
  const offset = relative(realpathSync(workspace), current.path);
  if (
    current.path !== command ||
    current.identity !== selection.identity ||
    !(offset.startsWith(`..${sep}`) || isAbsolute(offset))
  )
    throw new Error('Computer Use requires an unchanged installation outside the workspace.');
  const cwd = dirname(command);
  const args = selection.mode === 'observe' ? ['mcp', '--read-only'] : ['mcp'];
  const environment: Record<string, string> = {};
  for (const key of [
    'HOME',
    'USERPROFILE',
    'SystemRoot',
    'TEMP',
    'TMP',
    'LANG',
    'LC_ALL',
    'DISPLAY',
    'XDG_RUNTIME_DIR',
    'WAYLAND_DISPLAY',
    'XAUTHORITY',
    'DBUS_SESSION_BUS_ADDRESS',
    'APPDATA',
    'LOCALAPPDATA',
    'PROGRAMDATA',
  ]) {
    const value = env[key];
    if (value !== undefined) environment[key] = value;
  }
  const source = 'local' as const;
  const name = COMPUTER_USE_SERVER;
  const origin = 'desktop:computer-use';
  const entry: IMCPResolvedEntry = {
    source,
    name,
    origin,
    status: 'resolved',
    shadowed: [],
    definition: {
      name,
      source,
      origin,
      transport: 'stdio',
      command,
      cwd,
      args,
      unsetVariables: [],
    },
  };
  const authority: IMCPStdioAuthority = {
    generation: selection.identity,
    allowedRoot: cwd,
    environment,
    executables: [{ command, args: [args] }],
  };
  return { entry, authority };
}
