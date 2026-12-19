/**
 * Who turned notifications on in this browser. The next person must not get them, and the worker reports
 * what it showed in this person's name. It lies in the one store both the page and the worker reach.
 */
const STORE = 'notifications';
export const OWNER_ENTRY = '/notifications-of';

export async function readOwner(
  stores: Pick<CacheStorage, 'match'> = caches,
): Promise<string | undefined> {
  return (await stores.match(OWNER_ENTRY))?.text();
}
export async function writeOwner(person: string): Promise<void> {
  await (await caches.open(STORE)).put(OWNER_ENTRY, new Response(person));
}
export const clearOwner = (): Promise<boolean> => caches.delete(STORE);
