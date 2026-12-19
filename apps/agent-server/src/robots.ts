/**
 * What a site asks of automated readers in its robots.txt: the groups that name the reader, or else the
 * ones for everybody; the longest rule that fits the address decides, and permission wins a tie.
 */

interface IRule {
  allow: boolean;
  pattern: string;
}

/** Paths are compared as they are sent, while a site may write its own words as they are read. */
const asSent = (text: string): string =>
  text
    .replace(/[^\x21-\x7e]/gu, (character) => encodeURIComponent(character))
    .replace(/%[\da-f]{2}/giu, (code) => code.toUpperCase());

export function mayRead(text: string, reader: string, url: URL): boolean {
  const groups = groupsOf(text);
  const rules = groups.get(reader.toLowerCase()) ?? groups.get('*') ?? [];
  const path = asSent(url.pathname + url.search);
  let longest: IRule = { allow: true, pattern: '' };
  for (const rule of rules) {
    const longer = rule.pattern.length - longest.pattern.length;
    if ((longer > 0 || (longer === 0 && rule.allow)) && fits(rule.pattern, path)) longest = rule;
  }
  return longest.allow;
}

/** The rules under each reader's name; several groups of one name are one. */
function groupsOf(text: string): Map<string, IRule[]> {
  const groups = new Map<string, IRule[]>();
  let named: string[] = [];
  let naming = false;
  for (const line of text.split(/\r\n?|\n/u)) {
    const [, field = '', value = ''] = /^\s*([a-z-]+)\s*:([^#]*)/iu.exec(line) ?? [];
    const name = field.toLowerCase();
    const said = value.trim();
    if (name === 'user-agent') {
      // Names that follow each other share the rules after them.
      named = naming ? [...named, said.toLowerCase()] : [said.toLowerCase()];
      naming = true;
      if (!groups.has(said.toLowerCase())) groups.set(said.toLowerCase(), []);
    } else if (name === 'allow' || name === 'disallow') {
      naming = false;
      if (said === '') continue;
      for (const one of named)
        groups.get(one)?.push({ allow: name === 'allow', pattern: asSent(said) });
    }
  }
  return groups;
}

/**
 * Whether a path starts as the pattern says, where a star stands for anything and a `$` for the end. It
 * looks for the parts one after the other, so no pattern costs more than its length times the path's.
 */
function fits(pattern: string, path: string): boolean {
  const ends = pattern.endsWith('$');
  const [head = '', ...parts] = (ends ? pattern.slice(0, -1) : pattern).split('*');
  if (!path.startsWith(head)) return false;
  const tail = ends ? parts.pop() : undefined;
  let at = head.length;
  for (const part of parts) {
    const found = path.indexOf(part, at);
    if (found < 0) return false;
    at = found + part.length;
  }
  if (!ends) return true;
  return tail === undefined
    ? at === path.length
    : path.endsWith(tail) && path.length - tail.length >= at;
}
