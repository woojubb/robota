/** What the screen and the panel share of the line of time. */
import type { IWall } from './times';

/** The time beside the line, as short as the line of the conversation has it. */
export function EntryTime({ wall }: { wall?: IWall | undefined }) {
  return wall?.time ? (
    <time dateTime={`${wall.date}T${wall.time}`}>{wall.time.replace(/^0/u, '')}</time>
  ) : null;
}
