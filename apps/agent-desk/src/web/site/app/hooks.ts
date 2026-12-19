import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';

import { failureOf, type TFailure } from '../../api';

export interface ILoaded<T> {
  data?: T;
  failure?: TFailure;
  reload: () => void;
  /** Takes what a change on the server answered, without asking again. */
  set: (change: (data: T) => T) => void;
}

/** Reads something once for each `key`, and again on request; a late answer for an old key is dropped. */
export function useLoad<T>(key: string, read: (signal: AbortSignal) => Promise<T>): ILoaded<T> {
  const [result, setResult] = useState<{ key: string; data?: T; failure?: TFailure }>();
  const [attempt, setAttempt] = useState(0);
  const reader = useRef(read);
  reader.current = read;
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    reader.current(signal).then(
      (data) => {
        if (!signal.aborted) setResult({ key, data });
      },
      (error: unknown) => {
        if (!signal.aborted) setResult({ key, failure: failureOf(error) });
      },
    );
    return () => controller.abort();
  }, [key, attempt]);
  const set = useCallback((change: (data: T) => T) => {
    setResult((now) => (now?.data === undefined ? now : { ...now, data: change(now.data) }));
  }, []);
  const reload = useCallback(() => {
    setResult(undefined);
    setAttempt((count) => count + 1);
  }, []);
  const current = result?.key === key ? result : undefined;
  return { data: current?.data, failure: current?.failure, reload, set };
}

/** One request at a time, with what went wrong with the last one. */
export function useRequest() {
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<TFailure>();
  const running = useRef(false);
  const run = useCallback(async <T>(request: () => Promise<T>): Promise<T | undefined> => {
    if (running.current) return undefined;
    running.current = true;
    setPending(true);
    setFailure(undefined);
    try {
      return await request();
    } catch (error) {
      setFailure(failureOf(error));
      return undefined;
    } finally {
      running.current = false;
      setPending(false);
    }
  }, []);
  return { pending, failure, setFailure, run };
}

/** How long a deleted thing can be brought back before the server is told. */
export const UNDO_MS = 6_000;

interface IRemoval {
  timer: ReturnType<typeof setTimeout>;
  commit: (leaving: boolean) => Promise<void>;
}

/**
 * Deleting with a way back: the thing disappears at once and is deleted for real a little later, or
 * right away when the page is left. `commit` gets whether the page is going away.
 */
export function useRemovals(remove: (id: string, leaving: boolean) => Promise<void>) {
  const [removed, setRemoved] = useState<readonly string[]>([]);
  const [failure, setFailure] = useState<TFailure>();
  const pending = useRef(new Map<string, IRemoval>());
  const remover = useRef(remove);
  remover.current = remove;

  const forget = useCallback((id: string) => {
    pending.current.delete(id);
    setRemoved((ids) => ids.filter((other) => other !== id));
  }, []);
  const start = useCallback(
    (id: string) => {
      const commit = async (leaving: boolean) => {
        const entry = pending.current.get(id);
        if (!entry) return;
        clearTimeout(entry.timer);
        pending.current.delete(id);
        await remover.current(id, leaving).then(
          () => forget(id),
          (error: unknown) => {
            setFailure(failureOf(error));
            forget(id);
          },
        );
      };
      setFailure(undefined);
      setRemoved((ids) => [...ids, id]);
      pending.current.set(id, {
        timer: setTimeout(() => void commit(false), UNDO_MS),
        commit,
      });
    },
    [forget],
  );
  const undo = useCallback(
    (id: string) => {
      clearTimeout(pending.current.get(id)?.timer);
      forget(id);
    },
    [forget],
  );
  /** Deletes for real what still could be brought back. */
  const settle = useCallback(
    () => Promise.all([...pending.current.values()].map(({ commit }) => commit(false))),
    [],
  );
  useEffect(() => {
    const entries = pending.current;
    const flush = () => {
      for (const entry of [...entries.values()]) void entry.commit(true);
    };
    addEventListener('pagehide', flush);
    return () => {
      removeEventListener('pagehide', flush);
      flush();
    };
  }, []);
  return { removed, failure, start, undo, settle };
}

export function useMedia(query: string): boolean {
  return useSyncExternalStore(
    (listener) => {
      const media = matchMedia(query);
      media.addEventListener('change', listener);
      return () => media.removeEventListener('change', listener);
    },
    () => matchMedia(query).matches,
  );
}

export function useTitle(title: string | undefined): void {
  useEffect(() => {
    if (title) document.title = title;
  }, [title]);
}
