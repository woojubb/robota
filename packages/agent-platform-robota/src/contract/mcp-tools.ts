/**
 * Index one server's eligible tools by the names an agent sees. The wire replaces each
 * non-name UTF-16 unit, so a supplementary character occupies two underscores. Sanitizing
 * and truncating are lossy. An ambiguous catalog cannot identify a call by its public name.
 */
export function mcpToolIndex<T extends { readonly name: string }>(
  server: string,
  tools: readonly T[],
): ReadonlyMap<string, T> | undefined {
  const index = new Map<string, T>();
  for (const tool of tools) {
    const name = `${server}__${tool.name}`.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64);
    if (index.has(name)) return undefined;
    index.set(name, tool);
  }
  return index;
}
