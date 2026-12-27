/** A browser subscription belongs to a worker, a scope and an application server key. */
interface IPushWorker {
  scope: string;
  script: string;
  readyMs: number;
  /** Read only when the host uses push, after its browser support check. */
  page(): {
    location: Pick<Location, 'origin'>;
    navigator: Pick<Navigator, 'serviceWorker'>;
  };
}

export class PushWorkerError extends Error {
  constructor(readonly reason: 'conflict' | 'timeout') {
    super(reason);
  }
}

function keyBytes(key: string): Uint8Array<ArrayBuffer> {
  const standard = key.replaceAll('-', '+').replaceAll('_', '/');
  const padded = standard.padEnd(Math.ceil(standard.length / 4) * 4, '=');
  return Uint8Array.from(atob(padded), (char) => char.charCodeAt(0));
}

function matches(subscription: PushSubscription, wanted: Uint8Array): boolean {
  const used = subscription.options.applicationServerKey;
  if (!used) return false;
  const bytes = new Uint8Array(used);
  return bytes.length === wanted.length && bytes.every((byte, index) => byte === wanted[index]);
}

export function madeWithPushKey(subscription: PushSubscription, key: string): boolean {
  return matches(subscription, keyBytes(key));
}

function workers(registration: ServiceWorkerRegistration): ServiceWorker[] {
  return [registration.active, registration.waiting, registration.installing].filter(
    (worker): worker is ServiceWorker => !!worker,
  );
}

/** The page's controller may belong to another app. Follow the registration we were given. */
function activate(
  registration: ServiceWorkerRegistration,
  owns: (registration: ServiceWorkerRegistration) => boolean,
  readyMs: number,
): Promise<void> {
  if (!owns(registration)) throw new PushWorkerError('conflict');
  if (registration.active?.state === 'activated') return Promise.resolve();
  return new Promise((resolve, reject) => {
    const watched = new Set<ServiceWorker>();
    const finish = (error?: PushWorkerError) => {
      clearTimeout(timer);
      registration.removeEventListener('updatefound', watch);
      for (const worker of watched) worker.removeEventListener('statechange', watch);
      if (error) reject(error);
      else resolve();
    };
    const watch = () => {
      if (!owns(registration)) return finish(new PushWorkerError('conflict'));
      if (registration.active?.state === 'activated') return finish();
      for (const worker of workers(registration)) {
        if (watched.has(worker)) continue;
        watched.add(worker);
        worker.addEventListener('statechange', watch);
      }
    };
    const timer = setTimeout(() => finish(new PushWorkerError('timeout')), readyMs);
    registration.addEventListener('updatefound', watch);
    watch();
  });
}

/** No permission prompt or registration on a read. The caller owns consent and account policy. */
export function browserPush({ scope, script, readyMs, page }: IPushWorker) {
  const exact = (entry: ServiceWorkerRegistration) =>
    entry.scope === new URL(scope, page().location.origin).href;

  function owns(entry: ServiceWorkerRegistration): boolean {
    const all = workers(entry);
    const url = new URL(script, page().location.origin).href;
    return exact(entry) && all.length > 0 && all.every((worker) => worker.scriptURL === url);
  }

  async function registration(): Promise<ServiceWorkerRegistration | undefined> {
    const entry = await page().navigator.serviceWorker.getRegistration(scope);
    return entry && owns(entry) ? entry : undefined;
  }

  async function current(): Promise<PushSubscription | undefined> {
    const entry = await registration();
    if (!entry) return undefined;
    const held = await entry.pushManager.getSubscription();
    return held && owns(entry) ? held : undefined;
  }

  /** A matching key is necessary. The service decides if this person may reuse the subscription. */
  async function subscribe(
    readKey: () => string | Promise<string>,
    mayReuse: () => boolean | Promise<boolean>,
  ): Promise<PushSubscription> {
    const { serviceWorker } = page().navigator;
    const existing = await serviceWorker.getRegistration(scope);
    if (existing && exact(existing) && !owns(existing)) throw new PushWorkerError('conflict');
    const entry = await serviceWorker.register(script, { scope });
    await activate(entry, owns, readyMs);
    const key = keyBytes(await readKey());
    if (!owns(entry)) throw new PushWorkerError('conflict');
    const held = await entry.pushManager.getSubscription();
    if (held) {
      const reuse = matches(held, key) && (await mayReuse());
      if (!owns(entry)) throw new PushWorkerError('conflict');
      if (reuse) return held;
      await held.unsubscribe();
    }
    if (!owns(entry)) throw new PushWorkerError('conflict');
    const subscription = await entry.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: key,
    });
    if (!owns(entry)) throw new PushWorkerError('conflict');
    return subscription;
  }

  return { owns, registration, current, subscribe };
}
