import type { ICommandHostAdapters } from '@robota-sdk/agent-framework';

/**
 * Resolves when serve mode installs its process adapter on these adapters: the runtime host has
 * started by then, and a command's exit or restart reaches the runtime. Call it before the start.
 */
export function processAdapterInstalled(adapters: ICommandHostAdapters): Promise<void> {
  return new Promise<void>((resolve) => {
    let installed: ICommandHostAdapters['process'];
    Object.defineProperty(adapters, 'process', {
      configurable: true,
      enumerable: true,
      get: () => installed,
      set: (adapter: ICommandHostAdapters['process']) => {
        installed = adapter;
        resolve();
      },
    });
  });
}
