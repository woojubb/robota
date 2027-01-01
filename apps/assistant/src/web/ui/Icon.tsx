/** The few drawings the pages use: one 20 px grid, one stroke. Each stands beside words or a name. */
const PATHS = {
  talk: 'M6 3.5h8a3 3 0 0 1 3 3v4.5a3 3 0 0 1-3 3H9l-4 3v-3.2A3 3 0 0 1 3 11V6.5a3 3 0 0 1 3-3zM7 8.75h.1m2.9 0h.1m2.9 0h.1',
  agenda:
    'M5 4.5h10a2 2 0 0 1 2 2V15a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6.5a2 2 0 0 1 2-2zM3 9h14M6.5 3v3M13.5 3v3M7 13h.1m3 0h.1',
  memory: 'M6 3h8a1.5 1.5 0 0 1 1.5 1.5V17L10 13.5 4.5 17V4.5A1.5 1.5 0 0 1 6 3zM8 7h4',
  settings:
    'M3 6h3M10 6h7M3 14h7M14 14h3M6 6a2 2 0 1 1 4 0 2 2 0 1 1-4 0M10 14a2 2 0 1 1 4 0 2 2 0 1 1-4 0',
  send: 'M2 8 18 2l-6 16-3-7-7-3zM9 11l9-9',
  clock: 'M18 10a8 8 0 1 1-16 0 8 8 0 1 1 16 0M10 5.5V10l3 2',
  power: 'M10 2v7M5.5 4.7a7.2 7.2 0 1 0 9 0',
  screen: 'M2 3h16v11H2zM10 14v3M6 17h8',
  globe: 'M18 10a8 8 0 1 1-16 0 8 8 0 1 1 16 0M2 10h16m-5 0a3 8 0 1 1-6 0 3 8 0 1 1 6 0',
  undo: 'M8 4 3 9l5 5M3 9h9a5 5 0 0 1 5 5v2',
  down: 'M10 4v11.5M5 10.75l5 5 5-5',
  calendar: 'M3 5h14v12H3zM3 9h14M6.5 3v4M13.5 3v4M10 11v4M8 13h4',
  search: 'M14.5 8.5a6 6 0 1 1-12 0 6 6 0 0 1 12 0M13 13l4.5 4.5',
} as const;

export function Icon({ name }: { name: keyof typeof PATHS }) {
  return (
    <svg className="icon" viewBox="0 0 20 20" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  );
}
