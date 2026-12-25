import type { ChildProcess } from 'node:child_process';

/** What a checkpoint contender process reports to the test that started it. */
export interface IContenderMessage {
  type: 'ready' | 'captured' | 'done' | 'refused';
  id?: string;
  message?: string;
}

/**
 * The contender's next message. A contender that will not send one is told by `disconnect`, which
 * comes after every message its channel carried; `exit` has no order against them, and a contender
 * may send its last message and be gone.
 */
export function nextMessage(contender: ChildProcess): Promise<IContenderMessage> {
  return new Promise((resolve, reject) => {
    contender.once('error', reject);
    contender.once('disconnect', () => {
      reject(new Error('The contender disconnected before its message.'));
    });
    contender.once('message', (message) => resolve(message as IContenderMessage));
  });
}
