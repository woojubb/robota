/** Who may serve a call through the gateway; a member left out leaves that to the service. */
export interface IVercelAIGatewayRouting {
  /** The only companies a call may be sent to, by the service's names; it falls back to no other. */
  readonly only?: readonly string[];
  /** Ask for companies that keep nothing of what they are sent. */
  readonly zeroDataRetention?: boolean;
}

/** Whether a model that can think before it answers does. What it thinks counts as output it wrote. */
export interface IVercelAIGatewayReasoning {
  readonly enabled: boolean;
}

/**
 * The object a configuration states under `name`. A field it misspells is refused, because the service
 * would otherwise do as it likes while the configuration reads as if it did not.
 */
function stated(
  name: string,
  value: unknown,
  fields: readonly string[],
): Record<string, unknown> | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new Error(`${name} must be an object`);
  const misspelled = Object.keys(value).find((field) => !fields.includes(field));
  if (misspelled !== undefined) throw new Error(`${name} does not know the field ${misspelled}`);
  return value as Record<string, unknown>;
}

export function parseRouting(value: unknown): IVercelAIGatewayRouting | undefined {
  const routing = stated('routing', value, ['only', 'zeroDataRetention']);
  if (!routing) return undefined;
  const { only, zeroDataRetention } = routing;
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

export function parseReasoning(value: unknown): IVercelAIGatewayReasoning | undefined {
  const reasoning = stated('reasoning', value, ['enabled']);
  if (!reasoning) return undefined;
  if (typeof reasoning.enabled !== 'boolean')
    throw new Error('reasoning.enabled must be a boolean');
  return { enabled: reasoning.enabled };
}

function isNames(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((name) => typeof name === 'string' && name.length > 0)
  );
}
