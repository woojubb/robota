import { ProviderConfigError } from '../command-api/provider/provider-factory.js';

/**
 * Short model names a host teaches the framework.
 *
 * The framework knows no vendor's model names, so a short name such as `sonnet` in an agent
 * definition means something only to the composition root that chose its vendors. The map is keyed
 * by provider name (`IAIProvider.name`), because one short name can mean a different model at each
 * vendor and a name chosen for one must never be sent to another.
 */
export type TModelAliases = Readonly<Record<string, Readonly<Record<string, string>>>>;

/**
 * Resolve a model name an agent definition wrote, for the provider that will receive it.
 *
 * - With no map the name is passed as written.
 * - A name no provider in the map defines is a full model ID and is passed as written.
 * - A name the map defines for this provider resolves to that provider's model ID.
 * - A name the map defines only for other providers is refused by name: guessing would send one
 *   vendor's model to another.
 */
export function resolveModelAlias(
  name: string,
  providerName: string,
  aliases: TModelAliases | undefined,
): string {
  if (aliases === undefined) return name;
  const own = aliases[providerName]?.[name];
  if (own !== undefined) return own;
  const definedFor = Object.keys(aliases).filter(
    (provider) => aliases[provider]?.[name] !== undefined,
  );
  if (definedFor.length === 0) return name;
  throw new ProviderConfigError(
    `Model alias "${name}" is not defined for provider "${providerName}" (defined for: ` +
      `${definedFor.join(', ')}). Use a full model ID for this provider.`,
  );
}
