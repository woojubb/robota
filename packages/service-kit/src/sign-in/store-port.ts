/**
 * How the routes of signing in reach the rules, wherever those run: usually in another object, so every
 * call is a promise. Only digests cross it, next to the address itself.
 */

/** Why a code was not issued; the page is told only of `network_limit`, which says nothing of an address. */
export type TIssueCode = 'ok' | 'too_soon' | 'daily_limit' | 'network_limit' | 'closed';
export type TRedeem =
  | {
      kind: 'ok';
      userId: string;
      /** Left out by a service that does nothing more for a new account. */
      isNew?: boolean;
    }
  | { kind: 'wrong' }
  | { kind: 'expired' };

export interface ISignInStore {
  /** `address` is the digest the day's codes are counted under; without `allowNew` only an account gets one. */
  issueCode(
    email: string,
    net: string,
    request: string,
    hash: string,
    now: number,
    address: string,
    allowNew: boolean,
  ): Promise<TIssueCode>;
  /** The mail went out. */
  confirmCode(request: string): Promise<void>;
  /** The mail did not go out; `refund` gives the count of the day back. */
  withdrawCode(request: string, address: string, net: string, refund: boolean): Promise<void>;
  /** `newUserId` names the account when the address has none yet. */
  redeemCode(
    email: string,
    request: string,
    hash: string,
    sessionHash: string,
    newUserId: string,
    now: number,
    address: string,
  ): Promise<TRedeem>;
  getSession(hash: string, now: number): Promise<{ userId: string; email: string } | undefined>;
  endSession(hash: string): Promise<void>;
}
