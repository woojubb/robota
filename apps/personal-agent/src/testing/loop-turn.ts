/**
 * One turn of the event loop, for a test that holds something and shows that other work waits for it.
 * The goal book, its locks, the approvals and the stand-in sessions run on promises and synchronous file
 * calls alone, so whatever does not wait for what is held has gone to its end within the turn, on any
 * machine.
 */
export const loopTurn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** Whether the work ended, one way or the other, although the test still holds what it must wait for. */
export async function endedWhileHeld(work: Promise<unknown>): Promise<boolean> {
  let ended = false;
  const end = (): void => {
    ended = true;
  };
  void work.then(end, end);
  await loopTurn();
  return ended;
}
