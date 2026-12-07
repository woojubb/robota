/**
 * Contracts between the hosts of a split deployment. They are internal (never exposed by a gateway)
 * but versioned, because a gateway, a data host and executors can be deployed at different times.
 */
export const EXECUTOR_DISPATCH_PATH = '/internal/runs/dispatch';
export const COMMAND_PROTOCOL_VERSION = 7;
