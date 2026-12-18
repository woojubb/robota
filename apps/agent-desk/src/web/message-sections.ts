/**
 * The sections of a message file the visitor's page loads. Its bundle has nothing of the site or the
 * owner's side, and code it shares with them may use only these.
 */
export const CHAT_SECTIONS = ['common', 'errors', 'chat', 'visitor'] as const;
/** The sections the site never shows. */
export const NOT_SITE_SECTIONS = ['visitor', 'embed'] as const;
