import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { IKeybindingSnapshot } from '../keybinding-registry.js';
import {
  createNodeKeybindingsSource,
  type IKeybindingsSource,
  type TWatchDirectory,
} from '../node-keybindings-source.js';

/** What the next reads of the file answer; a read beyond them reaches the disk. */
const reads: (() => Promise<string>)[] = [];
vi.mock('node:fs/promises', async (importActual) => {
  const actual = await importActual<typeof import('node:fs/promises')>();
  const readFile = (...args: Parameters<typeof actual.readFile>) =>
    reads.shift()?.() ?? actual.readFile(...args);
  return { ...actual, readFile };
});

const roots: string[] = [];

async function temporaryRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'agent-test-keybindings-'));
  roots.push(root);
  return root;
}

const withSubmitKey = (key: string): string =>
  JSON.stringify({ version: 1, bindings: { 'chat-input': { submit: key } } });

const submitKeys = (snapshot: IKeybindingSnapshot) => snapshot.bindings['chat-input'].submit;

const nextSnapshot = (source: IKeybindingsSource): Promise<IKeybindingSnapshot> =>
  new Promise((resolve) => {
    const unsubscribe = source.subscribe((snapshot) => {
      unsubscribe();
      resolve(snapshot);
    });
  });

/** The next read of the file: `asked` resolves when it begins, and it ends when the test answers. */
function heldRead(): { asked: Promise<void>; answer(text: string): void } {
  let begin!: () => void;
  let answer!: (text: string) => void;
  const asked = new Promise<void>((resolve) => (begin = resolve));
  const text = new Promise<string>((resolve) => (answer = resolve));
  reads.push(() => {
    begin();
    return text;
  });
  return { asked, answer };
}

afterEach(async () => {
  reads.length = 0;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('Node keybindings source', () => {
  it('omits the schema when the host has no documentation URL', async () => {
    const root = await temporaryRoot();
    const source = createNodeKeybindingsSource({ filePath: join(root, 'keys.json') });
    expect(JSON.parse(await readFile(await source.ensureFile(), 'utf8'))).toEqual({ version: 1, bindings: {} });
    source.dispose();
  });

  it('uses only the host-selected file and schema when creating the sparse document', async () => {
    const root = await temporaryRoot();
    const filePath = join(root, 'host-config', 'keys.json');
    const schemaUrl = 'https://example.invalid/schemas/keys.json';
    const source = createNodeKeybindingsSource({ filePath, schemaUrl });
    const firstPath = await source.ensureFile();
    expect(firstPath).toBe(filePath);
    expect(JSON.parse(await readFile(firstPath, 'utf8'))).toEqual({
      $schema: schemaUrl,
      version: 1,
      bindings: {},
    });

    await writeFile(firstPath, '{"owned":true}\n', 'utf8');
    expect(await source.ensureFile()).toBe(firstPath);
    expect(await readFile(firstPath, 'utf8')).toBe('{"owned":true}\n');
    source.dispose();
  });

  it('shares one start, and a failed start leaves no half-started source', async () => {
    const root = await temporaryRoot();
    const source = createNodeKeybindingsSource({
      filePath: join(root, 'custom', 'keybindings.json'),
      schemaUrl: 'https://example.invalid/keys.json',
    });
    await Promise.all([source.start(), source.start()]);
    expect(source.isStarted()).toBe(true);
    source.dispose();
    expect(source.isStarted()).toBe(false);
    await expect(source.start()).rejects.toThrow(/disposed/i);
  });

  it('follows a replacement of the file through the file system', async () => {
    const root = await temporaryRoot();
    const filePath = join(root, 'keybindings.json');
    const source = createNodeKeybindingsSource({ filePath });
    await source.start();
    const changed = nextSnapshot(source);
    const replacement = join(root, 'keybindings.next.json');
    await writeFile(replacement, withSubmitKey('ctrl+k'), 'utf8');
    await rename(replacement, filePath);
    expect(submitKeys(await changed)).toEqual(['ctrl+k']);
    source.dispose();
  });
});

describe('Node keybindings source on a watcher the test drives', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  async function started(content = withSubmitKey('ctrl+j')) {
    const root = await temporaryRoot();
    const filePath = join(root, 'keybindings.json');
    await writeFile(filePath, content, 'utf8');
    const closed = vi.fn();
    const onDiagnostic = vi.fn();
    let report!: (fileName: string | null) => void;
    const watchDirectory: TWatchDirectory = (directory, onChange) => {
      expect(directory).toBe(root);
      report = onChange;
      return { close: closed };
    };
    const source = createNodeKeybindingsSource({ filePath, onDiagnostic, watchDirectory });
    await source.start();
    return {
      source,
      filePath,
      closed,
      onDiagnostic,
      /** The watcher reports a change of `fileName` and the reload it asks for begins. */
      change: (fileName: string | null) => {
        report(fileName);
        vi.runAllTimers();
      },
      report: (fileName: string | null) => report(fileName),
    };
  }

  it('publishes a changed document and keeps the last valid bindings on an invalid one', async () => {
    const { source, filePath, change, onDiagnostic } = await started();
    const valid = source.getSnapshot();
    expect(submitKeys(valid)).toEqual(['ctrl+j']);

    await writeFile(filePath, '{"version":1,"bindings":{"missing":{}}}', 'utf8');
    const refused = nextSnapshot(source);
    change('keybindings.json');
    expect(await refused).toMatchObject({ diagnostic: { path: '$.bindings.missing' } });
    expect(source.getSnapshot().bindings).toBe(valid.bindings);
    expect(source.getSnapshot().generation).toBeGreaterThan(valid.generation);
    expect(onDiagnostic).toHaveBeenCalledWith(expect.objectContaining({ file: filePath }));

    await writeFile(filePath, withSubmitKey('ctrl+k'), 'utf8');
    const accepted = nextSnapshot(source);
    change(null);
    expect(submitKeys(await accepted)).toEqual(['ctrl+k']);
    expect(source.getSnapshot().diagnostic).toBeUndefined();
  });

  it('publishes nothing for a report without a change, or about another file', async () => {
    const { source, filePath, change, report, onDiagnostic } = await started();
    const published = vi.fn();
    source.subscribe(published);
    const before = source.getSnapshot();
    change('keybindings.json');
    await source.reload();
    expect(source.getSnapshot()).toBe(before);

    await writeFile(filePath, 'not json', 'utf8');
    report('another.json');
    expect(vi.getTimerCount()).toBe(0);
    await source.reload();
    change('keybindings.json');
    await source.reload();
    expect(published).toHaveBeenCalledTimes(1);
    expect(onDiagnostic).toHaveBeenCalledTimes(1);
  });

  it('publishes a file that cannot be read once, and what it holds once it can', async () => {
    const { source, filePath, onDiagnostic } = await started();
    const text = await readFile(filePath, 'utf8');
    await rm(filePath);
    await mkdir(filePath);
    await source.reload();
    const unreadable = source.getSnapshot();
    expect(unreadable.diagnostic).toMatchObject({ file: filePath, path: '$' });
    await source.reload();
    expect(source.getSnapshot()).toBe(unreadable);
    expect(onDiagnostic).toHaveBeenCalledTimes(1);

    await rm(filePath, { recursive: true });
    await writeFile(filePath, text, 'utf8');
    await source.reload();
    expect(source.getSnapshot().diagnostic).toBeUndefined();
    expect(submitKeys(source.getSnapshot())).toEqual(['ctrl+j']);
  });

  it('ends on the later of two reloads, whichever read answers first', async () => {
    const { source } = await started();
    const older = heldRead();
    const newer = heldRead();
    const reloads = Promise.all([source.reload(), source.reload()]);
    newer.answer(withSubmitKey('ctrl+n'));
    older.answer(withSubmitKey('ctrl+o'));
    await reloads;
    expect(submitKeys(source.getSnapshot())).toEqual(['ctrl+n']);
  });

  it('publishes nothing once disposed, whatever was still under way', async () => {
    const { source, closed, report } = await started();
    const before = source.getSnapshot();
    const published = vi.fn();
    const held = heldRead();
    const reading = source.reload();
    await held.asked;
    report('keybindings.json');
    source.dispose();
    source.subscribe(published);
    expect(closed).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);

    held.answer(withSubmitKey('ctrl+k'));
    await reading;
    report('keybindings.json');
    expect(vi.getTimerCount()).toBe(0);
    expect(published).not.toHaveBeenCalled();
    expect(source.getSnapshot()).toBe(before);
  });
});
