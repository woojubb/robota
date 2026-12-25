export function checkFormerAddress(
  former: string,
  site: string,
  options?: {
    /** Milliseconds between two tries. */
    every?: number;
  },
): Promise<void>;
