/** Session notices shared by producers, wire decoders and renderers. */
export const SESSION_ERROR_CODES = Object.freeze([
  'auth',
  'rate_limit',
  'model_unavailable',
  'network',
  'provider',
] as const);
export type TSessionErrorCode = (typeof SESSION_ERROR_CODES)[number];
