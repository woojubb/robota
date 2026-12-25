import { posix, win32 } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  createOutputStyleRegistry,
  loadOutputStylesFromSources,
  parseOutputStyleFile,
} from '../output-style-registry.js';

describe('output style registry', () => {
  it('lists the five built-in styles and exposes concise guidance', () => {
    const registry = createOutputStyleRegistry();

    expect(registry.listOutputStyles().map((style) => style.id)).toEqual([
      'default',
      'concise',
      'proactive',
      'explanatory',
      'learning',
    ]);
    expect(registry.getOutputStyle('concise')).toMatchObject({
      name: 'Concise',
      source: 'built-in',
      tokenCost: 'low',
    });
    expect(registry.getOutputStyle('concise')?.instructions).toContain(
      'security warnings and destructive-action confirmations',
    );
    expect(registry.getOutputStyle('default')?.description).not.toMatch(/ConversationAgent/i);
  });

  it('loads Markdown styles with defaults and lets a higher-precedence source replace an id', () => {
    const registry = createOutputStyleRegistry([
      {
        scope: 'user',
        displayName: 'user',
        precedence: 10,
        files: [
          {
            fileName: 'brief.md',
            content: ['---', 'description: User brief', '---', 'Use a short numbered answer.'].join(
              '\n',
            ),
          },
        ],
      },
      {
        scope: 'project',
        displayName: 'project',
        precedence: 20,
        files: [
          {
            fileName: 'brief.md',
            content: [
              '---',
              'name: Project Brief',
              'keep-coding-instructions: true',
              'token-cost: medium',
              '---',
              'Use a short answer with a concrete example.',
            ].join('\n'),
          },
        ],
      },
    ]);

    expect(registry.getOutputStyle('brief')).toMatchObject({
      name: 'Project Brief',
      description: 'Custom output style: Project Brief',
      keepCodingInstructions: true,
      tokenCost: 'medium',
      source: 'project',
    });
  });

  it('isolates malformed files and reports the field-level reason', () => {
    const result = loadOutputStylesFromSources([
      {
        scope: 'user',
        displayName: 'user',
        precedence: 10,
        files: [{ fileName: 'broken.md', content: 'not markdown frontmatter' }],
      },
    ]);

    expect(result.loaded).toEqual([]);
    expect(result.errors).toEqual([
      expect.objectContaining({
        file: 'user/broken.md',
        error: 'frontmatter: expected an opening --- marker',
      }),
    ]);
  });

  it('reads each frontmatter value after the space that follows its colon', () => {
    const style = parseOutputStyleFile(
      {
        fileName: 'spaced.md',
        content: ['---', 'name:', 'description: \t  A spaced value  ', '---', 'Body.'].join('\n'),
      },
      'user',
    );

    expect(style).toMatchObject({ name: 'spaced', description: 'A spaced value' });
    expect(() =>
      parseOutputStyleFile(
        { fileName: 'split.md', content: ['---', 'name: a\rb', '---', 'Body.'].join('\n') },
        'user',
      ),
    ).toThrow('frontmatter: invalid entry at line 2');
  });

  it('reads a file with CRLF line endings as the same file with LF', () => {
    const lines = ['---', 'name: Brief', 'token-cost: low', '---', 'Answer briefly.', '', 'Stop.'];
    const read = (lineEnd: string) =>
      parseOutputStyleFile({ fileName: 'brief.md', content: lines.join(lineEnd) }, 'user');

    expect(read('\r\n')).toEqual(read('\n'));
    expect(read('\r\n')).toMatchObject({ name: 'Brief', tokenCost: 'low' });
  });

  it('reports an unknown key by name even when every object has a property of that name', () => {
    const content = ['---', 'constructor: x', '---', 'Body.'].join('\n');

    expect(() => parseOutputStyleFile({ fileName: 'keys.md', content }, 'user')).toThrow(
      'frontmatter.constructor: unknown field',
    );
  });

  it('rejects a frontmatter value that breaks its line behind a long whitespace run', () => {
    // Long enough that a parser which tries every split of the run does not end within a test's time.
    const hostile = `name:${'\t'.repeat(1_000_000)}\rx\ry`;

    const result = loadOutputStylesFromSources([
      {
        scope: 'user',
        displayName: 'user',
        precedence: 10,
        files: [{ fileName: 'pumped.md', content: ['---', hostile, '---', 'Body.'].join('\n') }],
      },
    ]);

    expect(result.errors).toEqual([
      expect.objectContaining({ error: 'frontmatter: invalid entry at line 2' }),
    ]);
  });
});

/**
 * The style id is the file's name without its extension. It was read with `node:path`; the package
 * reads the name itself now, and these hold it to what `node:path` gave for every name a directory
 * listing or a joined path can hand it.
 */
describe('output style file names', () => {
  const parse = (fileName: string) =>
    parseOutputStyleFile({ fileName, content: ['---', '---', 'Body.'].join('\n') }, 'user');
  const expected = (flavour: typeof posix, fileName: string) => ({
    id: flavour.basename(fileName, flavour.extname(fileName)).trim(),
    name: flavour.basename(fileName, '.md'),
  });

  it.each([
    'brief.md',
    'Brief.md',
    'a-b.md',
    ' padded.md',
    'x/brief.md',
    'x/y/z-style.md',
    'x/dir.v2/brief.md',
  ])('reads %s as node:path reads it', (fileName) => {
    const { id, name } = expected(posix, fileName);
    const style = parse(fileName);
    expect(style.id).toBe(id.toLowerCase());
    expect(style.name).toBe(name);
  });

  it.each(['.md', '..md', 'x/.md', 'a.b.md', 'a..md', 'a b.md', 'é.md', '-a.md', 'a_b.md'])(
    'refuses %s as node:path reads it: its stem is not a slug',
    (fileName) => {
      expect(expected(posix, fileName).id).not.toMatch(/^[a-z0-9][a-z0-9-]*$/i);
      expect(() => parse(fileName)).toThrow('id: expected the Markdown filename stem to be a slug');
    },
  );

  it('reads a Windows path joined with a backslash as node:path does on Windows', () => {
    const fileName = String.raw`styles\brief.md`;
    expect(win32.basename(fileName, win32.extname(fileName))).toBe('brief');
    expect(parse(fileName).id).toBe('brief');
  });
});
