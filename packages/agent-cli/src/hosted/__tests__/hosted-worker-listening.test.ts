import { describe, expect, it } from 'vitest';
import { followWorkerListening } from '../hosted-worker-listening.js';
import { webSocketListeningLine } from '../../modes/websocket-listening-line.js';

/** Feeds `pieces` to a follower; `port` is 'none' when no announcement was found in them. */
async function follow(pieces: readonly string[]) {
  let shown = '';
  const listening = followWorkerListening((text) => {
    shown += text;
  });
  for (const piece of pieces) listening.receive(piece);
  const kept = shown;
  listening.flush();
  const port = await Promise.race([listening.port, Promise.resolve('none' as const)]);
  return { port, shown, shownBeforeFlush: kept };
}

describe('a worker announcement of its WebSocket listener', () => {
  it.each([
    ['in one piece', ['before\nWebSocket listening on ws://127.0.0.1:43127\nafter\n']],
    ['character by character', [...'before\nWebSocket listening on ws://127.0.0.1:43127\nafter\n']],
  ])('is read and withheld when it arrives %s', async (_name, pieces) => {
    expect(await follow(pieces)).toMatchObject({ port: 43127, shown: 'before\nafter\n' });
  });

  it.each([
    'WebSocket listening on ws://127.0.0.1:43127', // not a complete line yet
    ' WebSocket listening on ws://127.0.0.1:43127\n',
    'WebSocket listening on ws://127.0.0.1:43127 \n',
    'WebSocket listening on ws://127.0.0.1:43127\r\n',
    'WebSocket listening on ws://127.0.0.1:0\n',
    'WebSocket listening on ws://127.0.0.1:65536\n',
    'WebSocket listening on ws://127.0.0.1:080\n',
    'WebSocket listening on ws://10.0.0.1:43127\n',
    'WebSocket listening on ws://127.0.0.1:43127?token=x\n',
  ])('is not any other text: %j', async (text) => {
    expect(await follow([text])).toMatchObject({ port: 'none', shown: text });
  });

  it('takes the first one and shows a later one as the worker wrote it', async () => {
    const first = `${webSocketListeningLine(1000)}\n`;
    const second = `${webSocketListeningLine(2000)}\n`;
    expect(await follow([first, second])).toMatchObject({ port: 1000, shown: second });
  });

  it('shows an unfinished line at once when it cannot become the announcement', async () => {
    for (const text of ['Enter passphrase: ', 'WebSocket listening on ws://127.0.0.1:0'])
      expect((await follow([text])).shownBeforeFlush).toBe(text);
    // This one still can, so it waits for the rest of its line.
    expect((await follow(['WebSocket listen'])).shownBeforeFlush).toBe('');
  });

  it('keeps back no line longer than an announcement, and does not find one inside it', async () => {
    const long = 'x'.repeat(200);
    const result = await follow([long, 'WebSocket listening on ws://127.0.0.1:43127\n']);
    expect(result.shownBeforeFlush).toBe(`${long}WebSocket listening on ws://127.0.0.1:43127\n`);
    expect(result.port).toBe('none');
  });
});
