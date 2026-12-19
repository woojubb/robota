/** The links of mails that stop them: what one stops stands in it, signed, so it needs no session. */
import { base64Url, safeEqual } from '@robota-sdk/service-kit';

/** `reminders`: to a person, by their id. `letters`: to an address, by its digest. */
export interface IStop {
  kind: 'reminders' | 'letters';
  whom: string;
}

async function sign(secret: string, text: string): Promise<string> {
  const bytes = (value: string) => new TextEncoder().encode(value);
  const algorithm = { name: 'HMAC', hash: 'SHA-256' };
  const key = await crypto.subtle.importKey('raw', bytes(secret), algorithm, false, ['sign']);
  return base64Url(new Uint8Array(await crypto.subtle.sign('HMAC', key, bytes(`stop\n${text}`))));
}

export async function stopToken(secret: string, { kind, whom }: IStop): Promise<string> {
  const said = `${kind}.${whom}`;
  return `${said}.${await sign(secret, said)}`;
}

export async function readStopToken(secret: string, token: string): Promise<IStop | undefined> {
  const [, kind, whom] = /^(reminders|letters)\.([\w-]{1,64})\.[\w-]{43}$/u.exec(token) ?? [];
  if (!kind || !whom) return undefined;
  const stop = { kind: kind as IStop['kind'], whom };
  return (await safeEqual(secret, token, await stopToken(secret, stop))) ? stop : undefined;
}
