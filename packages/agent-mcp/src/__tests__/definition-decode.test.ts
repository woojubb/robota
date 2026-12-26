/**
 * Strict decoding.
 *
 * Every refusal names the entry it refused. A decoder that returns a partial definition produces a
 * server that fails at connection time, by which point the operator can no longer see which file
 * it came from.
 */

import { describe, expect, it } from 'vitest';

import { decodeEntry, decodeSource, readRawEntries } from '../definition/decode.js';

import type { IMCPServerDefinitionRaw } from '../definition/types.js';

const raw = (entry: Record<string, unknown>, name = 'alpha'): IMCPServerDefinitionRaw => ({
  name,
  source: 'project',
  origin: '.mcp.json',
  entry,
});

describe('decodeEntry', () => {
  it('preserves explicit stateless selection and refuses unsupported selections', () => {
    expect(
      decodeEntry(raw({ type: 'http', url: 'https://a.example', protocolVersion: '2026-07-28' })),
    ).toMatchObject({ protocolVersion: '2026-07-28' });
    for (const protocolVersion of ['2025-11-25', 'future', 42, null]) {
      expect(
        decodeEntry(raw({ type: 'http', url: 'https://a.example', protocolVersion })),
      ).toMatchObject({ reason: expect.stringMatching(/protocolVersion/) });
    }
    for (const type of ['sse', 'ws']) {
      expect(
        decodeEntry(raw({ type, url: 'https://a.example', protocolVersion: '2026-07-28' })),
      ).toMatchObject({ reason: expect.stringMatching(/protocolVersion.*transport/) });
    }
  });

  it('decodes a stdio definition', () => {
    const decoded = decodeEntry(
      raw({ type: 'stdio', command: 'server', args: ['--port', '1'], cwd: 'work' }),
    );
    expect(decoded).toMatchObject({
      name: 'alpha',
      transport: 'stdio',
      command: 'server',
      args: ['--port', '1'],
      cwd: 'work',
    });
  });

  it('decodes an http definition and accepts streamable-http as the same transport', () => {
    expect(decodeEntry(raw({ type: 'http', url: 'https://a.example' }))).toMatchObject({
      transport: 'http',
      url: 'https://a.example',
    });
    expect(decodeEntry(raw({ type: 'streamable-http', url: 'https://a.example' }))).toMatchObject({
      transport: 'http',
    });
  });

  it('refuses an unknown transport and names the entry', () => {
    const decoded = decodeEntry(raw({ type: 'carrier-pigeon', url: 'https://a.example' }));
    expect(decoded).toMatchObject({ name: 'alpha', origin: '.mcp.json' });
    expect((decoded as { reason: string }).reason).toMatch(/unknown transport/);
  });

  it('refuses a stdio entry with no command', () => {
    expect((decodeEntry(raw({ type: 'stdio' })) as { reason: string }).reason).toMatch(
      /needs a non-empty `command`/,
    );
    expect(
      (decodeEntry(raw({ type: 'stdio', command: '  ' })) as { reason: string }).reason,
    ).toMatch(/needs a non-empty `command`/);
  });

  it('refuses malformed stdio cwd before resolution', () => {
    expect(
      (decodeEntry(raw({ type: 'stdio', command: 'x', cwd: '' })) as { reason: string }).reason,
    ).toMatch(/cwd/);
    expect(
      (decodeEntry(raw({ type: 'stdio', command: 'x', cwd: 1 })) as { reason: string }).reason,
    ).toMatch(/cwd/);
    expect(
      (decodeEntry(raw({ type: 'stdio', command: 'x', cwd: 'a\0b' })) as { reason: string }).reason,
    ).toMatch(/cwd/);
    expect(
      (
        decodeEntry(raw({ type: 'stdio', command: 'x', cwd: 'a'.repeat(16_385) })) as {
          reason: string;
        }
      ).reason,
    ).toMatch(/cwd/);
  });

  it('refuses a remote entry with no url', () => {
    for (const type of ['http', 'sse', 'ws']) {
      const decoded = decodeEntry(raw({ type })) as { reason: string };
      expect(decoded.reason).toMatch(/needs a non-empty `url`/);
    }
  });

  it('refuses a url with no type rather than reading it as stdio', () => {
    // The documented configuration error: a `url` and no `type` reads as a stdio server and then
    // fails at connection time. Refusing here says so while the file is still in front of someone.
    const decoded = decodeEntry(raw({ url: 'https://a.example' })) as { reason: string };
    expect(decoded.reason).toMatch(/declare `"type": "http"`/);
  });

  it('refuses mixed transport fields', () => {
    expect(
      (decodeEntry(raw({ type: 'http', url: 'https://a', cwd: 'work' })) as { reason: string })
        .reason,
    ).toMatch(/cwd/);
    expect(
      (decodeEntry(raw({ type: 'stdio', command: 'x', url: 'https://a' })) as { reason: string })
        .reason,
    ).toMatch(/must not carry a `url`/);
    expect(
      (decodeEntry(raw({ type: 'http', url: 'https://a', command: 'x' })) as { reason: string })
        .reason,
    ).toMatch(/must not carry a `command`/);
    expect(
      (decodeEntry(raw({ type: 'stdio', command: 'x', headers: { a: 'b' } })) as { reason: string })
        .reason,
    ).toMatch(/must not carry `headers`/);
    // The fourth pair. Decoded, it would silently drop `args`: a stdio entry mistyped as `http`
    // would lose its whole command line with nothing reported.
    expect(
      (
        decodeEntry(raw({ type: 'http', url: 'https://a', args: ['--secret', 'tok'] })) as {
          reason: string;
        }
      ).reason,
    ).toMatch(/must not carry `args`/);
  });

  it('carries `env` on a remote definition rather than dropping it', () => {
    // The deliberate asymmetry with `args` above: `env` on a remote transport is not acted on
    // today, but it is kept, so it stays visible in a projection and inside the fingerprint.
    // Whether a remote client should honor it is the client's call, not this decoder's.
    const decoded = decodeEntry(raw({ type: 'http', url: 'https://a', env: { A: 'b' } }));
    expect((decoded as { reason?: string }).reason).toBeUndefined();
    expect((decoded as { env?: Record<string, string> }).env).toEqual({ A: 'b' });
  });

  it('refuses non-string args, env and header values', () => {
    expect(
      (decodeEntry(raw({ type: 'stdio', command: 'x', args: ['a', 2] })) as { reason: string })
        .reason,
    ).toMatch(/`args` must be an array of strings/);
    expect(
      (decodeEntry(raw({ type: 'stdio', command: 'x', env: { A: 1 } })) as { reason: string })
        .reason,
    ).toMatch(/`env\.A` must be a string/);
    expect(
      (
        decodeEntry(raw({ type: 'http', url: 'https://a', headers: { A: null } })) as {
          reason: string;
        }
      ).reason,
    ).toMatch(/`headers\.A` must be a string/);
  });

  it.each([5000, 0, 'soon'])('takes no `timeout`: %s is ignored as any unknown key is', (value) => {
    const entry = { type: 'stdio', command: 'x' };
    expect(decodeEntry(raw({ ...entry, timeout: value }))).toEqual(decodeEntry(raw(entry)));
  });
});

describe('readRawEntries and decodeSource', () => {
  it('reports a non-object container as one problem with no entry name', () => {
    const { entries, problems } = readRawEntries('nope', 'user', 'user.json');
    expect(entries).toEqual([]);
    expect(problems).toEqual([
      {
        name: '',
        source: 'user',
        origin: 'user.json',
        reason: 'the configuration root is not an object',
      },
    ]);
  });

  it('refuses a container with no `mcpServers` key instead of reading it as a server map', () => {
    // Read as a server map, a `{"servers": {…}}` file would produce a bogus server named `servers`
    // rather than say that the file declares none.
    const wrapped = decodeSource(
      { mcpServers: { a: { type: 'stdio', command: 'x' } } },
      'user',
      'u',
    );
    expect(wrapped.definitions).toHaveLength(1);

    const bare = decodeSource({ a: { type: 'stdio', command: 'x' } }, 'user', 'u');
    expect(bare.definitions).toEqual([]);
    expect(bare.problems).toEqual([
      { name: '', source: 'user', origin: 'u', reason: 'no `mcpServers` key' },
    ]);
  });

  it('keeps good entries when a sibling entry is refused', () => {
    const { definitions, problems } = decodeSource(
      { mcpServers: { good: { type: 'stdio', command: 'x' }, bad: { type: 'nope' } } },
      'project',
      '.mcp.json',
    );
    expect(definitions.map((definition) => definition.name)).toEqual(['good']);
    expect(problems.map((problem) => problem.name)).toEqual(['bad']);
  });

  it('refuses an entry that is not an object', () => {
    const { problems } = decodeSource({ mcpServers: { a: 'https://a.example' } }, 'user', 'u');
    expect(problems[0]!.reason).toMatch(/is not an object/);
  });
});
