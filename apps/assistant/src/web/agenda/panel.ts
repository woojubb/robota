import { useMemo } from 'react';

import { useDesk } from '../app/desk';
import { groupOpen } from './groups';
import { useTimes } from './times';

const SHOWN = 6;

/** The conversation can omit a reminder only when the panel is showing that occurrence. */
export function useAgendaPanel(visible: boolean) {
  const { entries, next } = useDesk();
  const times = useTimes();
  const { now, zone } = times;
  const rows = useMemo(() => {
    if (!visible) return [];
    return groupOpen(entries, now, zone)
      .flatMap(({ kind, entries }) =>
        entries.map((placed) => ({ ...placed, left: kind === 'left' })),
      )
      .slice(0, SHOWN);
  }, [entries, now, zone, visible]);
  const showsNext =
    next !== undefined &&
    rows.some(
      ({ entry, at }) => at && entry.title === next.title && Date.parse(at) === Date.parse(next.at),
    );
  return { rows, times, showsNext };
}

export type TAgendaPanel = ReturnType<typeof useAgendaPanel>;
