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
  ready: boolean;
}

/** Gate for one process. Producers take a permit before yielding and hold it until their work settles. */
export function createUnitActivity() {
  let active = 0;
  let seal: IUnitActivitySeal | undefined;
  // Retained for the life of this process so a delayed request cannot seal after cancellation.
  const released = new Map<string, string | null>();

  return {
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

    freezeIfIdle(operationId: string, checkpoint?: () => undefined): TUnitActivityFreezeResult {
      if (released.has(operationId)) return { status: 'released' };
      if (seal !== undefined) {
        return seal.operationId === operationId && seal.ready
          ? { ...seal.receipt }
          : { status: 'conflict' };
      }
      if (active > 0) return { status: 'busy' };

      const receipt: IFrozenUnitActivity = { status: 'frozen', token: randomUUID() };
      const checking: IUnitActivitySeal = { operationId, receipt, ready: false };
      seal = checking;
      try {
        checkpoint?.();
        checking.ready = true;
        return { ...receipt };
      } catch (error) {
        seal = undefined;
        throw error;
      }
    },

    release(operationId: string, token: string): TUnitActivityReleaseResult {
      const releasedToken = released.get(operationId);
      if (typeof releasedToken === 'string' && releasedToken === token) {
        return { status: 'released' };
      }
      if (
        seal?.ready !== true ||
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
