import {
  announcedWebSocketPort,
  webSocketListeningLine,
} from '../modes/websocket-listening-line.js';

const LONGEST_ANNOUNCEMENT = webSocketListeningLine(65_535).length;

export interface IHostedWorkerListening {
  /** The port of the first announcement; never settles when the worker makes none. */
  readonly port: Promise<number>;
  /** Take the next piece of the worker's stderr. */
  readonly receive: (text: string) => void;
  /** Hand on the start of a line that was still kept back when the worker ended. */
  readonly flush: () => void;
}

/**
 * Reads a worker's stderr for the line that says its WebSocket listener is bound, and forwards every
 * other byte in order. That line is not forwarded: its address is one inside the task VM. Only the
 * start of a line that may still become the announcement is kept back, so an endless line is not.
 */
export function followWorkerListening(forward: (text: string) => void): IHostedWorkerListening {
  let announce!: (port: number) => void;
  const port = new Promise<number>((resolve) => {
    announce = resolve;
  });
  let announced = false;
  let kept = '';
  let insideOtherLine = false;
  const receive = (text: string): void => {
    let output = '';
    for (const piece of text.split(/(?<=\n)/u)) {
      const line = kept + piece;
      const complete = line.endsWith('\n');
      kept = '';
      if (!announced && !insideOtherLine) {
        if (!complete && line.length <= LONGEST_ANNOUNCEMENT) {
          kept = line;
          continue;
        }
        const found = complete ? announcedWebSocketPort(line.slice(0, -1)) : undefined;
        if (found !== undefined) {
          announced = true;
          announce(found);
          continue;
        }
      }
      insideOtherLine = !complete;
      output += line;
    }
    if (output.length > 0) forward(output);
  };
  const flush = (): void => {
    const rest = kept;
    kept = '';
    if (rest.length > 0) forward(rest);
  };
  return { port, receive, flush };
}
