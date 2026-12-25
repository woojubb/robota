import { builtInOutputStyles } from './output-styles.js';

import type {
  IOutputStyle,
  IOutputStyleFile,
  IOutputStyleLoadResult,
  IOutputStyleRegistry,
  IOutputStyleSource,
  IOutputStyleSummary,
  TOutputStyleSource,
  TOutputStyleTokenCost,
} from './output-style-types.js';

export { builtInOutputStyles } from './output-styles.js';

const TOKEN_COSTS = new Set<TOutputStyleTokenCost>([
  'baseline',
  'low',
  'medium',
  'high',
  'unspecified',
]);

const LINE_BREAK = /[\n\r\u2028\u2029]/;

function stripScalarQuotes(value: string): string {
  const quote = value.charAt(0);
  const quoted = value.length > 1 && (quote === '"' || quote === "'") && value.endsWith(quote);
  return quoted ? value.slice(1, -1) : value;
}

/**
 * The `key: value` of a frontmatter line, or undefined when it is not one: a slug before the first
 * colon, and a value on one line after it. The line is passed over once and never re-split, so
 * reading it takes time in proportion to its length whatever it holds.
 */
function parseEntry(line: string): { key: string; value: string } | undefined {
  const colon = line.indexOf(':');
  if (colon < 0) return undefined;
  const key = line.slice(0, colon);
  const value = line.slice(colon + 1).trimStart();
  if (!/^[a-z][a-z0-9-]*$/.test(key) || LINE_BREAK.test(value)) return undefined;
  return { key, value: stripScalarQuotes(value.trimEnd()) };
}

function parseBoolean(field: string, raw: string): boolean {
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  throw new Error(`${field}: expected boolean, received "${raw}"`);
}

function parseFrontmatter(
  fileName: string,
  content: string,
): { values: Record<string, string>; instructions: string } {
  const lines = content.split(/\r?\n/);
  if (lines[0]?.trim() !== '---') {
    throw new Error('frontmatter: expected an opening --- marker');
  }
  // Without a prototype, a key such as `constructor` is not taken for one already read.
  const values: Record<string, string> = Object.create(null);
  let end = -1;
  for (let index = 1; index < lines.length; index += 1) {
    const line = lines[index]!;
    if (line.trim() === '---') {
      end = index;
      break;
    }
    if (line.trim() === '') continue;
    const entry = parseEntry(line);
    if (!entry) throw new Error(`frontmatter: invalid entry at line ${index + 1}`);
    const { key, value } = entry;
    if (values[key] !== undefined) throw new Error(`frontmatter.${key}: duplicate field`);
    values[key] = value;
  }
  if (end < 0) throw new Error('frontmatter: expected a closing --- marker');
  const unknown = Object.keys(values).filter(
    (key) => !['name', 'description', 'keep-coding-instructions', 'token-cost'].includes(key),
  );
  if (unknown.length > 0) {
    throw new Error(`frontmatter.${unknown[0]}: unknown field`);
  }
  return {
    values,
    instructions: lines
      .slice(end + 1)
      .join('\n')
      .trim(),
  };
}

/**
 * The file's name without its final extension. Either separator ends a directory part, since a host
 * that joined the name to a directory may have used either; a name that is only an extension
 * (`.md`) keeps it, as `path.basename` does.
 */
function fileStem(fileName: string): string {
  const name = fileName.slice(Math.max(fileName.lastIndexOf('/'), fileName.lastIndexOf('\\')) + 1);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
}

function fileId(fileName: string): string {
  const id = fileStem(fileName).trim();
  if (!/^[a-z0-9][a-z0-9-]*$/i.test(id)) {
    throw new Error(`id: expected the Markdown filename stem to be a slug, received "${id}"`);
  }
  return id.toLowerCase();
}

export function parseOutputStyleFile(
  file: IOutputStyleFile,
  source: TOutputStyleSource,
): IOutputStyle {
  if (!file.fileName.endsWith('.md')) {
    throw new Error('file: expected a .md output-style file');
  }
  const id = fileId(file.fileName);
  const parsed = parseFrontmatter(file.fileName, file.content);
  const name = parsed.values.name?.trim() || fileStem(file.fileName);
  const description = parsed.values.description?.trim() || `Custom output style: ${name}`;
  const keepCodingInstructions =
    parsed.values['keep-coding-instructions'] === undefined
      ? false
      : parseBoolean(
          'frontmatter.keep-coding-instructions',
          parsed.values['keep-coding-instructions'],
        );
  const tokenCost = parsed.values['token-cost'] ?? 'unspecified';
  if (!TOKEN_COSTS.has(tokenCost as TOutputStyleTokenCost)) {
    throw new Error(
      `frontmatter.token-cost: expected baseline|low|medium|high|unspecified, received "${tokenCost}"`,
    );
  }
  if (parsed.instructions.length === 0) {
    throw new Error('body: expected non-empty style instructions');
  }
  return {
    id,
    name,
    description,
    instructions: parsed.instructions,
    keepCodingInstructions,
    tokenCost: tokenCost as TOutputStyleTokenCost,
    source,
  };
}

function summarize(style: IOutputStyle): IOutputStyleSummary {
  return {
    id: style.id,
    name: style.name,
    description: style.description,
    tokenCost: style.tokenCost,
    source: style.source,
  };
}

export function loadOutputStylesFromSources(
  sources: readonly IOutputStyleSource[],
): IOutputStyleLoadResult {
  const styles = new Map<string, IOutputStyle>();
  const errors: { file: string; error: string }[] = [];
  for (const style of builtInOutputStyles) styles.set(style.id, style);

  const orderedSources = [...sources].sort((a, b) => a.precedence - b.precedence);
  for (const source of orderedSources) {
    const seenInSource = new Set<string>();
    for (const file of [...source.files].sort((a, b) => a.fileName.localeCompare(b.fileName))) {
      const displayFile = `${source.displayName}/${file.fileName}`;
      let style: IOutputStyle;
      try {
        style = parseOutputStyleFile(file, source.scope);
      } catch (error) {
        errors.push({
          file: displayFile,
          error: error instanceof Error ? error.message : String(error),
        });
        continue;
      }
      if (seenInSource.has(style.id)) {
        errors.push({ file: displayFile, error: `duplicate style id "${style.id}" in source` });
        continue;
      }
      seenInSource.add(style.id);
      if (styles.get(style.id)?.source === 'built-in') {
        errors.push({
          file: displayFile,
          error: `style id "${style.id}" collides with a built-in`,
        });
        continue;
      }
      styles.set(style.id, style);
    }
  }
  return {
    styles: [...styles.values()],
    loaded: [...styles.values()]
      .filter((style) => style.source !== 'built-in')
      .map((style) => style.id),
    errors,
  };
}

export function createOutputStyleRegistry(
  sources: readonly IOutputStyleSource[] = [],
): IOutputStyleRegistry {
  const loaded = loadOutputStylesFromSources(sources);
  const byId = new Map(loaded.styles.map((style) => [style.id, style]));
  return {
    listOutputStyles: () => loaded.styles.map(summarize),
    getOutputStyle: (id: string) => byId.get(id),
  };
}
