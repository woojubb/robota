/**
 * A knowledge store in an owner-only folder: one JSON record per page (the source of truth), a
 * Markdown rendering beside it that a person can read and export without Robota, an `index.md` of
 * every page, and a `log.md` that grows with every change and is rewritten only to forget.
 */
import { oneLine, renderPageMarkdown } from '@robota-sdk/knowledge-wiki';

import type { IStateFiles } from '../base/host/host.js';
import type { IKnowledgeStore, IWikiLogEntry, IWikiPage } from '@robota-sdk/knowledge-wiki';

const PAGE_ID = /^[a-z0-9][a-z0-9-]{0,79}$/;

const LOG_FILE = 'log.jsonl';
const LOG_MARKDOWN_FILE = 'log.md';
const INDEX_FILE = 'index.md';

function logLine(entry: IWikiLogEntry): string {
  return `- ${entry.at} ${entry.action}${entry.pageId === undefined ? '' : ` ${entry.pageId}`}: ${entry.summary}\n`;
}

export function createFileKnowledgeStore(files: IStateFiles): IKnowledgeStore {
  const pages = files.folder('pages');
  const readEntries = (): IWikiLogEntry[] =>
    (files.read(LOG_FILE) ?? '')
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => JSON.parse(line) as IWikiLogEntry);

  const assertId = (id: string): void => {
    if (!PAGE_ID.test(id)) throw new Error(`Invalid wiki page id: ${id}`);
  };
  const readPage = (id: string): IWikiPage | undefined => {
    const text = pages.read(`${id}.json`);
    return text === undefined ? undefined : (JSON.parse(text) as IWikiPage);
  };
  const listIds = (): string[] =>
    pages
      .list()
      .filter((name) => name.endsWith('.json'))
      .map((name) => name.slice(0, -'.json'.length))
      .filter((id) => PAGE_ID.test(id));
  const writeIndex = (): void => {
    const all = listIds()
      .map(readPage)
      .filter((page): page is IWikiPage => page !== undefined)
      .sort((a, b) => a.title.localeCompare(b.title));
    const lines = [
      '# Index',
      '',
      ...all.map((page) => `- [${oneLine(page.title)}](pages/${page.id}.md) — ${page.kind}`),
      '',
    ];
    files.write(INDEX_FILE, lines.join('\n'));
  };

  return {
    listPages: async () =>
      listIds()
        .map(readPage)
        .filter((page): page is IWikiPage => page !== undefined),
    getPage: async (id) => (PAGE_ID.test(id) ? readPage(id) : undefined),
    putPage: async (page) => {
      assertId(page.id);
      pages.write(`${page.id}.json`, `${JSON.stringify(page, null, 2)}\n`);
      pages.write(`${page.id}.md`, renderPageMarkdown(page));
      writeIndex();
    },
    deletePage: async (id) => {
      assertId(id);
      pages.remove(`${id}.json`);
      pages.remove(`${id}.md`);
      writeIndex();
    },
    appendLog: async (entry) => {
      files.append(LOG_FILE, `${JSON.stringify(entry)}\n`);
      files.append(LOG_MARKDOWN_FILE, logLine(entry));
    },
    readLog: async (limit) => readEntries().slice(-limit).reverse(),
    rewriteLog: async (keep) => {
      const kept = readEntries().filter(keep);
      files.write(LOG_FILE, kept.map((entry) => `${JSON.stringify(entry)}\n`).join(''));
      files.write(LOG_MARKDOWN_FILE, kept.map(logLine).join(''));
    },
  };
}
