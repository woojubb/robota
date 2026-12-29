import { mailboxOf } from '../domain/address.js';
import { accountUsageKey, reservationDayKey } from '../domain/records.js';
import type { ISecretBox } from '../kernel/secret-box.js';
import type { IRunRecords } from './ports.js';

/**
 * What the use of an owner's day is counted under: a mark of the mailbox, so the day goes on when the
 * account is deleted and the person signs up again, or signs up with another tag on the address, while
 * the row tells the address to no one. Without a keyring there is no way to make such a mark, and the
 * day is counted under the account's id, so it ends with the account.
 */
export async function accountDayKey(
  records: Pick<IRunRecords, 'getAccount'>,
  ownerId: string,
  secretBox: ISecretBox | undefined,
  reserved = false,
): Promise<string> {
  const email = secretBox && (await records.getAccount(ownerId))?.email;
  const key = accountUsageKey(
    secretBox && email ? await secretBox.mark(`account-day:${mailboxOf(email)}`) : ownerId,
  );
  return reserved ? reservationDayKey(key) : key;
}
