import { useStdout } from 'ink';
import { useCallback, useSyncExternalStore } from 'react';

/** What a stream that is no terminal, and so has no size, is taken to be. */
const DEFAULT_COLUMNS = 80;
const DEFAULT_ROWS = 24;

/**
 * The size of the terminal now. Ink lays the last tree out again when the terminal is resized but
 * renders nothing anew, so a component that sizes its own text has to follow the resize itself.
 */
export function useTerminalSize(): { readonly columns: number; readonly rows: number } {
  const { stdout } = useStdout();
  const subscribe = useCallback(
    (onResize: () => void) => {
      stdout.on('resize', onResize);
      return () => {
        stdout.off('resize', onResize);
      };
    },
    [stdout],
  );
  const columns = useSyncExternalStore(subscribe, () => stdout.columns ?? DEFAULT_COLUMNS);
  const rows = useSyncExternalStore(subscribe, () => stdout.rows ?? DEFAULT_ROWS);
  return { columns, rows };
}
