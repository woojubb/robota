/** The way to the one directory, from the Worker and from the people's objects. */
import type { IEnv } from '../env';

/** Near the people it is made for. */
export const NEAR = { locationHint: 'apac-ne' } as const;

export const directoryOf = ({ DIRECTORY }: IEnv) =>
  DIRECTORY.get(DIRECTORY.idFromName('directory'), NEAR);
