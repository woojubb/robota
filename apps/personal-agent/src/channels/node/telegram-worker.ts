import { closeSync, constants, fstatSync, openSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, sep } from 'node:path';
import { createTelegramApi } from './telegram-api.js';
import type { TBotCall, TBotRequest } from './telegram-api.js';
import type { IEgressDeps } from '@robota-sdk/agent-core/node';

function readToken(file: string, stateDir: string): string {
  const outside = relative(realpathSync(stateDir), realpathSync(file));
  if (!isAbsolute(outside) && !outside.startsWith('..' + sep))
    throw new Error('Private file required');
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (
      !stat.isFile() ||
      stat.size > 256 ||
      stat.nlink !== 1 ||
      (process.platform !== 'win32' &&
        (stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0))
    ) {
      throw new Error('Private file required');
    }
    const token = readFileSync(fd, 'utf8').trim();
    if (!/^[1-9]\d*:[a-zA-Z0-9_-]+$/u.test(token)) throw new Error('Invalid bot credential');
    return token;
  } finally {
    closeSync(fd);
  }
}

/** The dedicated process sees no provider settings and exits with the private pipe. */
export function serveTelegram(network: IEgressDeps = {}): void {
  if (!process.send) throw new Error('Missing private pipe');
  const [owner, file, state] = process.argv.slice(2);
  let call: TBotCall;
  try {
    if (!file || !state || !Number.isSafeInteger(Number(owner)) || Number(owner) <= 0)
      throw new Error();
    call = createTelegramApi(readToken(file, state), Number(owner), network);
  } catch {
    call = async () => ({ kind: 'refused' });
  }
  process.once('disconnect', () => process.exit(0));
  process.on('message', ({ id, request }: { id: number; request: TBotRequest }) => {
    void call(request)
      .then((response) => process.send?.({ id, response }))
      .catch(() => process.exit(1));
  });
  process.send('ready');
}
