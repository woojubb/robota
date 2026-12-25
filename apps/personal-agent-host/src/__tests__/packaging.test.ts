import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

/**
 * The security properties of the compose bundle, read from its files: nothing here starts Docker.
 * A change that weakens one of them fails here before it reaches a server.
 */
const BUNDLE = fileURLToPath(new URL('../../../../docker/personal-agent-host/', import.meta.url));
const SRC = fileURLToPath(new URL('../', import.meta.url));

const read = (name: string): string => readFileSync(`${BUNDLE}${name}`, 'utf8');

interface IService {
  image?: string;
  build?: unknown;
  profiles?: string[];
  network_mode?: string;
  read_only?: boolean;
  cap_drop?: string[];
  cap_add?: string[];
  security_opt?: string[];
  privileged?: boolean;
  ports?: unknown[];
  restart?: string;
  entrypoint?: string[];
  volumes?: string[];
  environment?: Record<string, string>;
  pid?: string;
  user?: string;
  command?: string[];
}

const compose = parse(read('compose.yaml')) as { services: Record<string, IService> };
const controlPlane = compose.services['control-plane'];
const proxy = compose.services.proxy;

/** A mount as [source, target], with each ${NAME:-default} replaced by its default. */
const mountOf = (volume: string): [string, string] => {
  const [source, target] = volume.replace(/\$\{[A-Z_]+:-([^}]*)\}/gu, '$1').split(':');
  return [source, target];
};

describe('the compose file', () => {
  it('has the control plane, the proxy and two build-only image services, and no unit or account', () => {
    expect(Object.keys(compose.services).sort()).toEqual([
      'control-plane',
      'guard-image',
      'proxy',
      'unit-image',
    ]);
  });

  it('keeps the control plane off every network, read-only and without capabilities', () => {
    expect(controlPlane.network_mode).toBe('none');
    expect(controlPlane.ports ?? []).toEqual([]);
    expect(controlPlane.read_only).toBe(true);
    expect(controlPlane.cap_drop).toEqual(['ALL']);
    expect(controlPlane.cap_add).toBeUndefined();
    expect(controlPlane.privileged).toBeFalsy();
    expect(controlPlane.pid).toBeUndefined();
    expect(controlPlane.security_opt).toContain('no-new-privileges:true');
  });

  it('gives the control plane the engine socket and the state directory as its only mounts', () => {
    expect((controlPlane.volumes ?? []).map((v) => mountOf(v)[1]).sort()).toEqual([
      '/var/lib/personal-agent-host',
      '/var/run/docker.sock',
    ]);
  });

  it('runs the proxy on the host network with only the capability to bind ports', () => {
    expect(proxy.network_mode).toBe('host');
    expect(proxy.cap_drop).toEqual(['ALL']);
    expect(proxy.cap_add).toEqual(['NET_BIND_SERVICE']);
    expect(proxy.read_only).toBe(true);
    expect(proxy.privileged).toBeFalsy();
    expect(proxy.security_opt).toContain('no-new-privileges:true');
  });

  it('never gives the proxy the engine socket or the whole state directory', () => {
    const sources = (proxy.volumes ?? []).map((v) => mountOf(v)[0]);
    expect(sources).not.toContain('/var/run/docker.sock');
    expect(sources).not.toContain('/var/lib/personal-agent-host');
    expect(sources).toContain('/var/lib/personal-agent-host/proxy');
  });

  it('passes the same listener policy to the proxy and control plane', () => {
    expect(controlPlane.environment?.PERSONAL_AGENT_HOST_PROXY_BIND).toBe(
      '${PERSONAL_AGENT_HOST_PROXY_BIND:-}',
    );
    expect(proxy.environment?.PERSONAL_AGENT_HOST_PROXY_BIND).toBe(
      controlPlane.environment?.PERSONAL_AGENT_HOST_PROXY_BIND,
    );
    expect(proxy.command).toEqual(['/bin/sh', '/etc/caddy/proxy-start.sh']);
    expect(proxy.volumes).toContain('./proxy-start.sh:/etc/caddy/proxy-start.sh:ro');
  });

  it('resumes only the selected listener policy and refuses an invalid mode', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pah-proxy-start-'));
    try {
      writeFileSync(join(dir, 'caddy'), '#!/bin/sh\nprintf "%s\\n" "$XDG_CONFIG_HOME" "$*"\n', {
        mode: 0o755,
      });
      const launch = (bind: string) =>
        spawnSync('sh', [`${BUNDLE}proxy-start.sh`], {
          env: {
            PATH: `${dir}:${process.env.PATH ?? ''}`,
            XDG_CONFIG_HOME: '/config',
            PERSONAL_AGENT_HOST_PROXY_BIND: bind,
          },
          encoding: 'utf8',
        });
      const publicMode = launch('');
      const localMode = launch('127.0.0.1');
      expect(publicMode.status).toBe(0);
      expect(localMode.status).toBe(0);
      expect(publicMode.stdout).toMatch(/^\/config\n.* --resume\n$/u);
      expect(localMode.stdout).toBe(publicMode.stdout.replace('/config\n', '/config/loopback\n'));
      const invalid = launch('0.0.0.0');
      expect(invalid.status).toBe(1);
      expect(invalid.stdout).toBe('');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('shares the proxy admin socket as a file in a directory, never as a TCP port', () => {
    const env = controlPlane.environment ?? {};
    expect(env.PERSONAL_AGENT_HOST_PROXY_ADMIN_SOCKET).toMatch(/^\/.+\.sock$/u);
    expect(env.PERSONAL_AGENT_HOST_PROXY_ADMIN_LISTEN).toMatch(/^\/.+\.sock$/u);
    expect(proxy.ports ?? []).toEqual([]);
    const bootstrap = read('proxy.Caddyfile');
    expect(bootstrap).toMatch(/^\s*admin unix\/\/\S+\|0600$/mu);
    expect(bootstrap).not.toMatch(/^\s*admin\s+(?!unix)/mu);
  });

  it('never runs a unit from compose and leaves the build-only services unable to start one', () => {
    for (const name of ['unit-image', 'guard-image']) {
      const service = compose.services[name];
      expect(service.profiles).toEqual(['build']);
      expect(service.entrypoint).toEqual(['/bin/false']);
      expect(service.network_mode).toBe('none');
      expect(service.restart).toBeUndefined();
      expect(service.ports ?? []).toEqual([]);
    }
    for (const service of Object.values(compose.services)) {
      expect(service.restart === undefined || service.restart === 'unless-stopped').toBe(true);
    }
    expect(
      Object.entries(compose.services)
        .filter(([, s]) => s.image === 'personal-agent:local')
        .map(([name]) => name),
    ).toEqual(['unit-image']);
  });

  it('pins every pulled image by digest and keeps the proxy image in step with its pin file', () => {
    expect(proxy.image).toMatch(/@sha256:[0-9a-f]{64}$/u);
    expect(proxy.image).toBe(read('caddy.image').trim());
    for (const file of ['control-plane/Dockerfile', 'guard/Dockerfile']) {
      const froms = read(file)
        .split('\n')
        .filter((line) => /^FROM\s/u.test(line));
      expect(froms.length).toBeGreaterThan(0);
      for (const line of froms) expect(line).toMatch(/@sha256:[0-9a-f]{64}/u);
    }
  });

  it('passes the control plane only settings it reads, and no credential', () => {
    const config = readFileSync(`${SRC}config.ts`, 'utf8');
    for (const name of Object.keys(controlPlane.environment ?? {})) {
      expect(name.startsWith('PERSONAL_AGENT_HOST_')).toBe(true);
      expect(name).not.toMatch(/KEY|SECRET|TOKEN|PASSWORD/u);
      expect(config).toContain(`'${name.slice('PERSONAL_AGENT_HOST_'.length)}'`);
    }
  });
});

describe('the example settings', () => {
  const lines = read('example.env')
    .split('\n')
    .filter((line) => line.trim() !== '' && !line.startsWith('#'));

  it('lists names with placeholders only, never anything that looks like a secret', () => {
    for (const line of lines) {
      expect(line).toMatch(/^PERSONAL_AGENT_HOST_[A-Z_]+=\S*$/u);
      expect(line.split('=')[0]).not.toMatch(/KEY|SECRET|TOKEN|PASSWORD/u);
      expect(line.split('=')[1]).not.toMatch(/^(sk-|ghp_|xox|AKIA)|[A-Za-z0-9+/]{32,}/u);
    }
  });

  it('names every setting the compose file takes from the environment', () => {
    const names = new Set(lines.map((line) => line.split('=')[0]));
    const used = [...read('compose.yaml').matchAll(/\$\{(PERSONAL_AGENT_HOST_[A-Z_]+)/gu)].map(
      (match) => match[1],
    );
    expect(used.length).toBeGreaterThan(0);
    for (const name of used) expect(names.has(name)).toBe(true);
  });
});

function sh(args: string[], env: Record<string, string> = {}, bundle = BUNDLE) {
  return spawnSync('sh', [join(bundle, 'install.sh'), ...args], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', ...env },
    timeout: 60_000,
  });
}

/**
 * A dry run on a machine of the test's own: a copy of the bundle, and first on PATH every tool the
 * script asks about the machine. `grep` is one, because the script looks for nf_tables with it.
 */
function dryRun(engine: 'answers' | 'does not answer') {
  const dir = mkdtempSync(join(tmpdir(), 'pah-install-'));
  try {
    const [bundle, bin, state] = ['bundle', 'bin', 'state'].map((name) => join(dir, name));
    mkdirSync(bundle);
    mkdirSync(bin);
    for (const name of ['install.sh', 'compose.yaml'])
      writeFileSync(join(bundle, name), read(name));
    const calls = join(dir, 'calls.txt');
    const tools = {
      uname: 'echo Linux',
      grep: 'exit 0',
      docker: `echo "$*" >>'${calls}'; ${engine === 'answers' ? 'echo 1.41' : 'exit 1'}`,
    };
    for (const [name, body] of Object.entries(tools)) {
      writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    }
    const { status, stdout, stderr } = sh(
      ['--dry-run'],
      {
        PATH: `${bin}:${process.env.PATH ?? ''}`,
        PERSONAL_AGENT_HOST_STATE_PATH: state,
      },
      bundle,
    );
    return {
      status,
      stdout: stdout.replaceAll(dir, '<dir>'),
      stderr,
      engineCalls: readFileSync(calls, 'utf8').trim().split('\n'),
      left: [...readdirSync(dir), ...readdirSync(bundle)].sort(),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** What `dryRun` itself puts on the machine. */
const UNCHANGED = ['bin', 'bundle', 'calls.txt', 'compose.yaml', 'install.sh'];

describe('the installer', () => {
  it('is valid shell', () => {
    expect(spawnSync('sh', ['-n', `${BUNDLE}install.sh`]).status).toBe(0);
  });

  it('prints its usage for --help and refuses an unknown argument before changing anything', () => {
    const help = sh(['--help']);
    expect(help.status).toBe(0);
    expect(help.stdout).toContain('--dry-run');
    const bad = sh(['--install-everything']);
    expect(bad.status).toBe(2);
    expect(bad.stderr).toContain('Usage');
  });

  it.skipIf(process.getuid?.() === 0)('refuses to run as a user other than root', () => {
    const result = sh([]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('run this as root');
  });

  it('prints its plan on a complete machine and changes nothing in a dry run', () => {
    const { stdout, ...rest } = dryRun('answers');
    expect(rest).toEqual({
      status: 0,
      stderr: '',
      engineCalls: ['info', 'version --format {{.Server.APIVersion}}', 'compose version'],
      left: UNCHANGED,
    });
    expect(stdout).toMatch(/^== Checking the prerequisites\n== Plan \(nothing was changed\)\n/u);
    expect(stdout).toContain('  create <dir>/state and <dir>/state/proxy, owner-only');
    expect(stdout).toContain('  write <dir>/bundle/.env from the settings');
  });

  it('names the part a machine is missing and prints no plan', () => {
    expect(dryRun('does not answer')).toEqual({
      status: 1,
      stdout: '== Checking the prerequisites\n',
      stderr:
        'missing: a reachable container engine: is the Docker service running, and are you root?\n' +
        'install: fix the problems above, then run this again\n',
      engineCalls: ['info'],
      left: UNCHANGED,
    });
  });

  it('refuses a state path that is not a plain absolute path', () => {
    for (const path of ['relative/dir', '/var/../etc', '/a b']) {
      const result = sh(['--dry-run'], { PERSONAL_AGENT_HOST_STATE_PATH: path });
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain('STATE_PATH');
    }
  });

  describe('the installed wrapper', () => {
    // A pseudo-terminal for the wrapper's stdout and/or stdin: Python's pty module is on both
    // macOS and the CI runners; a machine without Python skips the test.
    const pty = `
import os, pty, subprocess, sys
wrapper, mode = sys.argv[1], sys.argv[2]
master, slave = pty.openpty()
stdin = slave if mode == 'both' else subprocess.DEVNULL
stdout = slave if mode in ('both', 'stdout') else subprocess.PIPE
done = subprocess.run(['sh', wrapper, 'backup', 'alice'], stdin=stdin, stdout=stdout, stderr=subprocess.PIPE)
sys.exit(done.returncode)
`;
    const python = spawnSync('python3', ['--version']).status === 0;

    function wrapperCalls(mode: 'both' | 'stdout' | 'neither'): string {
      const dir = mkdtempSync(join(tmpdir(), 'pah-wrapper-'));
      try {
        const script = read('install.sh');
        const body = /cat >"\$wrapper\.new" <<EOF\n([\s\S]*?)\nEOF\n/u.exec(script)?.[1] ?? '';
        expect(body).toContain('docker exec');
        const wrapper = join(dir, 'wrapper.sh');
        writeFileSync(
          wrapper,
          body.replaceAll('$container', 'the-control-plane').replaceAll('\\$', '$'),
        );
        mkdirSync(join(dir, 'bin'));
        const record = join(dir, 'calls.txt');
        writeFileSync(
          join(dir, 'bin', 'docker'),
          `#!/bin/sh\nprintf '%s\\n' "$*" >> '${record}'\n`,
          { mode: 0o755 },
        );
        const run = spawnSync('python3', ['-I', '-c', pty, wrapper, mode], {
          env: { PATH: `${join(dir, 'bin')}:${process.env.PATH ?? ''}` },
          encoding: 'utf8',
        });
        expect(run.status).toBe(0);
        return readFileSync(record, 'utf8').trim();
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }

    it.skipIf(!python)(
      'tells the CLI when only stdout is a terminal, so backup still refuses to write to it',
      () => {
        expect(wrapperCalls('stdout')).toBe(
          'exec -i -e PERSONAL_AGENT_HOST_STDOUT_TTY=1 the-control-plane personal-agent-host backup alice',
        );
      },
    );

    it.skipIf(!python)(
      'allocates a terminal only when both ends are one, and passes no flag otherwise',
      () => {
        expect(wrapperCalls('both')).toBe(
          'exec -it the-control-plane personal-agent-host backup alice',
        );
        expect(wrapperCalls('neither')).toBe(
          'exec -i the-control-plane personal-agent-host backup alice',
        );
      },
    );
  });

  it('never asks for or stores a model key, and works under a restrictive umask', () => {
    const script = read('install.sh');
    expect(script).not.toMatch(/API_KEY|secrets\.env|Paste the|read -s|stty -echo/u);
    expect(script).toMatch(/^umask 077$/mu);
    expect(script).toContain("'run this as root");
  });
});
