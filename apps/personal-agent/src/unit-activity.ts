import { randomUUID } from 'node:crypto';

interface IFrozenUnitActivity {
  readonly status: 'frozen';
  readonly token: string;
}

export type TUnitActivityFreezeResult =
  IFrozenUnitActivity | { readonly status: 'busy' | 'conflict' | 'released' };

type TUnitActivityReleaseResult = { readonly status: 'released' | 'conflict' };

interface IUnitActivitySeal {
  readonly operationId: string;
  readonly receipt: IFrozenUnitActivity;
  phase: 'checkpointing' | 'invalid-pending' | 'ready';
}

function observeThenable(value: unknown): Promise<unknown> | undefined {
  if (
    value === null ||
    (typeof value !== 'object' && typeof value !== 'function') ||
    !('then' in value)
  ) {
    return undefined;
  }
  const then = value.then;
  if (typeof then !== 'function') return undefined;
  return Promise.resolve({
    then(resolve: (result: unknown) => void, reject: (reason: unknown) => void): void {
      Reflect.apply(then, value, [resolve, reject]);
    },
  });
}

/** Gate for one process. Producers take a permit before yielding and hold it until their work settles. */
export function createUnitActivity() {
  let active = 0;
  let seal: IUnitActivitySeal | undefined;
  // Retained for the life of this process so a delayed request cannot seal after cancellation.
  const released = new Map<string, string | null>();

  return {
    /** True only while the sealed unit is synchronously checkpointing. */
    isCheckpointing(): boolean {
      return seal?.phase === 'checkpointing';
    },

    /** The gate is authoritative even when a caller other than the controller released it. */
    operationStatus(operationId: string): TUnitActivityFreezeResult | { status: 'unknown' } {
      if (released.has(operationId)) return { status: 'released' };
      if (seal?.operationId === operationId) {
        return seal.phase === 'ready' ? { ...seal.receipt } : { status: 'busy' };
      }
      return { status: 'unknown' };
    },

    enter(): (() => void) | undefined {
      if (seal !== undefined) return undefined;
      active += 1;
      let left = false;
      return () => {
        if (left) return;
        left = true;
        active -= 1;
      };
    },

    freezeIfIdle(operationId: string, checkpoint: () => undefined): TUnitActivityFreezeResult {
      if (released.has(operationId)) return { status: 'released' };
      if (seal?.phase === 'invalid-pending') return { status: 'busy' };
      if (seal !== undefined) {
        return seal.operationId === operationId && seal.phase === 'ready'
          ? { ...seal.receipt }
          : { status: 'conflict' };
      }
      if (active > 0) return { status: 'busy' };
      if (typeof checkpoint !== 'function') {
        throw new TypeError('Unit freeze requires a synchronous checkpoint.');
      }

      const receipt: IFrozenUnitActivity = { status: 'frozen', token: randomUUID() };
      const checking: IUnitActivitySeal = { operationId, receipt, phase: 'checkpointing' };
      seal = checking;
      try {
        const acknowledgment: unknown = checkpoint();
        if (acknowledgment !== undefined) {
          const completion = observeThenable(acknowledgment);
          if (completion !== undefined) {
            // A programming error must not make the operation ready or open admissions while its
            // callback may still be running. Settlement only clears this failed attempt.
            checking.phase = 'invalid-pending';
            const clear = (): void => {
              if (seal === checking) seal = undefined;
            };
            void completion.then(clear, clear);
          }
          throw new TypeError('Unit checkpoint must finish synchronously and return no value.');
        }
        checking.phase = 'ready';
        return { ...receipt };
      } catch (error) {
        if (checking.phase !== 'invalid-pending') seal = undefined;
        throw error;
      }
    },

    release(operationId: string, token: string): TUnitActivityReleaseResult {
      const releasedToken = released.get(operationId);
      if (typeof releasedToken === 'string' && releasedToken === token) {
        return { status: 'released' };
      }
      if (
        seal?.phase !== 'ready' ||
        seal.operationId !== operationId ||
        seal.receipt.token !== token
      ) {
        return { status: 'conflict' };
      }
      released.set(operationId, token);
      seal = undefined;
      return { status: 'released' };
    },

    cancel(operationId: string): TUnitActivityReleaseResult {
      if (released.has(operationId)) return { status: 'released' };
      if (seal !== undefined) return { status: 'conflict' };
      released.set(operationId, null);
      return { status: 'released' };
    },
  };
}
