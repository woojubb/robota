/** A knowledge store held in memory: for tests, and for a host that keeps state elsewhere. */
import type { IKnowledgeStore, IWikiLogEntry, IWikiPage } from '@robota-sdk/knowledge-wiki';

export function createMemoryKnowledgeStore(): IKnowledgeStore {
  const pages = new Map<string, IWikiPage>();
  const log: IWikiLogEntry[] = [];
  return {
    listPages: async () => [...pages.values()],
    getPage: async (id) => pages.get(id),
    putPage: async (page) => {
      pages.set(page.id, page);
    },
    deletePage: async (id) => {
      pages.delete(id);
    },
    appendLog: async (entry) => {
      log.push(entry);
    },
    readLog: async (limit) => log.slice(-limit).reverse(),
    rewriteLog: async (keep) => {
      const kept = log.filter(keep);
      log.splice(0, log.length, ...kept);
    },
  };
}
