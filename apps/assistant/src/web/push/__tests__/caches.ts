/** The one kind of store a page and its service worker both reach, which jsdom does not have. */
export function standInCaches(): Pick<CacheStorage, 'open' | 'match' | 'delete'> {
  const stores = new Map<string, Map<string, string>>();
  const path = (request: RequestInfo | URL) =>
    new URL(String(request), 'https://desk.example').pathname;
  const answer = (text: string | undefined) =>
    text === undefined ? undefined : new Response(text);
  return {
    async open(name) {
      const entries = stores.get(name) ?? new Map<string, string>();
      stores.set(name, entries);
      return {
        put: async (request: RequestInfo | URL, response: Response) =>
          void entries.set(path(request), await response.text()),
        match: async (request: RequestInfo | URL) => answer(entries.get(path(request))),
      } as unknown as Cache;
    },
    match: async (request) =>
      answer([...stores.values()].map((entries) => entries.get(path(request))).find(Boolean)),
    delete: async (name) => stores.delete(name),
  };
}
