/** What a page has to know about a mailed code too: the server's rules and the form go by the same. */
export const CODE_DIGITS = 6;
export const CODE_LIFETIME_MS = 10 * 60_000;
/** How soon another one is mailed to the same address. */
export const CODE_RESEND_MS = 60_000;
