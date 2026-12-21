export const ERROR_CODES = [
  'invalid',
  'signed_out',
  'forbidden',
  'not_found',
  'code_wrong',
  'code_expired',
  'codes_daily_limit',
  'rate_limited',
  /** As many entries, memories, devices or waiting messages as there may be. */
  'full',
  'person_daily_limit',
  'service_daily_limit',
  /** A date or time that has passed. */
  'past',
  /** The thing was changed or decided elsewhere in the meantime. */
  'conflict',
  'unavailable',
  /** A service asked for credentials this no-auth connection cannot provide. */
  'sign_in_required',
] as const;
export type TErrorCode = (typeof ERROR_CODES)[number];

export interface IErrorBody {
  error: { code: TErrorCode; message: string };
}
