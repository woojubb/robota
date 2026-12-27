/** The few drawings the pages use: one 20 px grid, one stroke. Each stands beside words or a name. */
const PATHS = {
  send: 'M10 16V4.5M5 9.25 10 4.25l5 5',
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
