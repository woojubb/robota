/** Something the person asks the server for: one at a time, and what became of it when it was refused. */
import { useRef, useState } from 'react';

import { CallError } from '../app/client';
import { useDesk } from '../app/desk';
import { useWords } from '../app/words';
import { words } from '../messages/actions';

export type TProblem = CallError['code'];

export interface IAttempt {
  busy: boolean;
  problem?: TProblem;
  /** Runs the work unless the last one is still under way; `undefined` when it was not done. */
  attempt<T extends object>(
    work: () => Promise<T>,
    refused?: (problem: TProblem) => void,
  ): Promise<T | undefined>;
  forget(): void;
}

export function useAttempt(): IAttempt {
  const { signedOut } = useDesk();
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<TProblem>();
  return {
    busy,
    ...(problem ? { problem } : {}),
    forget: () => setProblem(undefined),
    async attempt(work, refused) {
      if (running.current) return undefined;
      running.current = true;
      setBusy(true);
      setProblem(undefined);
      try {
        return await work();
      } catch (error) {
        const code = error instanceof CallError ? error.code : 'unavailable';
        setProblem(code);
        refused?.(code);
        if (code === 'signed_out') signedOut();
        return undefined;
      } finally {
        running.current = false;
        setBusy(false);
      }
    },
  };
}

/** Why something was refused: in the words of the place where it happened, or in general ones. */
export function useProblemWords(): (
  code: TProblem,
  own?: Partial<Record<TProblem, string>>,
) => string {
  const { common } = useWords(words);
  return (code, own = {}) =>
    own[code] ?? (code in common ? common[code as keyof typeof common] : common.other);
}

export function Problem({ text }: { text?: string | undefined }) {
  return text ? (
    <p className="problem" role="alert">
      {text}
    </p>
  ) : null;
}
