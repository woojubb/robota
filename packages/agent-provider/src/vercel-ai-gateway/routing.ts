/** Who may serve a call through the gateway; a member left out leaves that to the service. */
export interface IVercelAIGatewayRouting {
  /** The only companies a call may be sent to, by the service's names; it falls back to no other. */
  readonly only?: readonly string[];
  /** Ask for companies that keep nothing of what they are sent. */
  readonly zeroDataRetention?: boolean;
}

/**
 * The routing a configuration states. Anything it misspells is refused, because the service would
 * otherwise send calls wherever it likes while the configuration reads as if it did not.
 */
export function parseRouting(value: unknown): IVercelAIGatewayRouting | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new Error('routing must be an object');
  const { only, zeroDataRetention, ...unknown } = value as Record<string, unknown>;
  const [misspelled] = Object.keys(unknown);
  if (misspelled !== undefined) throw new Error(`routing does not know the field ${misspelled}`);
  if (only === undefined && zeroDataRetention === undefined)
    throw new Error('routing must name only or zeroDataRetention');
  if (only !== undefined && !isNames(only))
    throw new Error('routing.only must list at least one name');
  if (zeroDataRetention !== undefined && typeof zeroDataRetention !== 'boolean')
    throw new Error('routing.zeroDataRetention must be a boolean');
  return {
    ...(only !== undefined && { only: [...only] }),
    ...(zeroDataRetention !== undefined && { zeroDataRetention }),
  };
}

function isNames(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((name) => typeof name === 'string' && name.length > 0)
  );
}
