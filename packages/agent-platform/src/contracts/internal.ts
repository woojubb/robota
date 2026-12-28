/**
 * Contracts between the hosts of a split deployment. They are internal (never exposed by a gateway)
 * but versioned, because a gateway, a data host and executors can be deployed at different times.
 */
export const EXECUTOR_DISPATCH_PATH = '/internal/runs/dispatch';
export const COMMAND_PROTOCOL_VERSION = 7;
/**
 * A backup travels whole: one request to the gateway, then one command to the data host. It stays under
 * the command limit with room for the command around it, and a gateway reads a restore up to this size.
 */
export const MAX_BACKUP_BYTES = 1000 * 1024;

/** Only the proof of an original submission needs space beyond the request budget. */
export const RETIREMENT_ENVELOPE = 'submission';
