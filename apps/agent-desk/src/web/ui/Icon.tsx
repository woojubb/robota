/** The few drawings the pages use: one 20 px grid, one stroke. */
const PATHS = {
  send: 'M10 16V4.5M5 9.25 10 4.25l5 5',
  search: 'M9 14.5a5.5 5.5 0 1 0 0-11 5.5 5.5 0 0 0 0 11ZM13 13l3.75 3.75',
  envelope: 'M3 5.25h14v9.5H3zM3.25 5.5 10 10.75l6.75-5.25',
  check: 'm4 10.5 4 4 8-9',
  close: 'm5 5 10 10M15 5 5 15',
  back: 'M16 10H4.5M9.25 5l-5 5 5 5',
  down: 'm5 7.75 5 5 5-5',
  plus: 'M10 4v12M4 10h12',
  alert: 'M10 17.25a7.25 7.25 0 1 0 0-14.5 7.25 7.25 0 0 0 0 14.5ZM10 6.5v4.25M10 13.4v.1',
  open: 'M8 4H4v12h12v-4M11.5 3.75h4.75V8.5M16 4l-7 7',
  share: 'M10 12.5V3.25M6.5 6.5 10 3l3.5 3.5M5.5 9.25H4v7.5h12v-7.5h-1.5',
  copy: 'M7 7h9.25v9.25H7zM13 7V3.75H3.75V13H7',
  restart: 'M4.25 10a5.75 5.75 0 1 0 1.9-4.28M6.25 2.75v3.2h3.2',
  flag: 'M5 17.25V3.5h9.5L12.75 7l1.75 3.5H5',
  chat: 'M3.25 4.25h13.5v9.5H9L5.5 16.75v-3H3.25z',
} as const;

export type TIconName = keyof typeof PATHS;

export function Icon({ name }: { name: TIconName }) {
  return (
    <svg className="icon" viewBox="0 0 20 20" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  );
}

/** The desk bell: the product's mark. */
export function Bell() {
  return (
    <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M4.5 16a7.5 7.5 0 0 1 15 0M3 16h18M5 19.25h14M12 8.5V5.25M9.75 5.25h4.5" />
    </svg>
  );
}
