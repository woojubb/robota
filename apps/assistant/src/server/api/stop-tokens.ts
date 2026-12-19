/** The links of mails that stop them: what one stops stands in it, signed, so it needs no session. */
import { safeEqual, signature } from '@robota-sdk/service-kit';

/** `reminders`: to a person, by their id. `letters`: to an address, by its digest. */
export interface IStop {
  kind: 'reminders' | 'letters';
  whom: string;
}

export async function stopToken(secret: string, { kind, whom }: IStop): Promise<string> {
  const said = `${kind}.${whom}`;
  return `${said}.${await signature(secret, 'stop', said)}`;
}

export async function readStopToken(secret: string, token: string): Promise<IStop | undefined> {
  const [, kind, whom] = /^(reminders|letters)\.([\w-]{1,64})\.[\w-]{43}$/u.exec(token) ?? [];
  if (!kind || !whom) return undefined;
  const stop = { kind: kind as IStop['kind'], whom };
  return (await safeEqual(secret, token, await stopToken(secret, stop))) ? stop : undefined;
}
