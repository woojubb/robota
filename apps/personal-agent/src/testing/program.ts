/** A program in a process of its own, for a test in which one dies, stalls or holds a lock. */
const FROM_SOURCE = new URL('./from-source.mjs', import.meta.url).href;

/** What Node is started with to run `program`, an ES module that may import any TypeScript of the app. */
export const programArgs = (program: string): string[] => [
  '--import',
  FROM_SOURCE,
  '--input-type=module',
  '-e',
  program,
];
