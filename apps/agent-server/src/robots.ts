/**
 * What a site asks of automated readers in its robots.txt: the groups that name the reader, or else the
 * ones for everybody; the longest rule that fits the address decides, and permission wins a tie.
 */

export interface ISiteRule {
  allow: boolean;
  pattern: string;
}

/** A site may write what it likes here, and every rule kept is compared with every address asked of it. */
const MAX_RULES = 2_000;
const MAX_RULE_CHARS = 1_000;
const MAX_KEPT_CHARS = 100_000;

/** Paths are compared as they are sent, while a site may write its own words as they are read. */
const asSent = (text: string): string =>
  text
    .replace(/[^\x21-\x7e]+/gu, (characters) => encodeURIComponent(characters))
    .replace(/%[\da-f]{2}/giu, (code) => code.toUpperCase());

/** Rules in the order they came, as many as there is room for. */
class KeptRules {
  readonly rules: ISiteRule[] = [];
  private room = MAX_KEPT_CHARS;

  add(rule: ISiteRule): void {
    const { length } = rule.pattern;
    if (this.rules.length >= MAX_RULES || length > MAX_RULE_CHARS || length > this.room) return;
    this.rules.push(rule);
    this.room -= length;
  }
}

/** The rules that hold for a reader; several groups of one name are one, and other names are passed over. */
export function rulesFor(text: string, reader: string): ISiteRule[] {
  const everybody = new KeptRules();
  let own: KeptRules | undefined;
  // Whom the rules that follow are for; names that follow each other share them.
  let named = { reader: false, everybody: false };
  let naming = false;
  for (const line of text.split(/\r\n?|\n/u)) {
    const [, field = '', value = ''] = /^\s*([a-z-]+)\s*:([^#]*)/iu.exec(line) ?? [];
    const name = field.toLowerCase();
    const said = value.trim();
    if (name === 'user-agent') {
      if (!naming) named = { reader: false, everybody: false };
      naming = true;
      if (said === '*') named.everybody = true;
      if (said.toLowerCase() === reader.toLowerCase()) {
        named.reader = true;
        own ??= new KeptRules();
      }
    } else if (name === 'allow' || name === 'disallow') {
      naming = false;
      if (said === '' || said.length > MAX_RULE_CHARS) continue;
      const rule = { allow: name === 'allow', pattern: asSent(said) };
      if (named.reader) own?.add(rule);
      if (named.everybody) everybody.add(rule);
    }
  }
  return (own ?? everybody).rules;
}

export function mayRead(rules: readonly ISiteRule[], url: URL): boolean {
  const path = asSent(url.pathname + url.search);
  let longest: ISiteRule = { allow: true, pattern: '' };
  for (const rule of rules) {
    const longer = rule.pattern.length - longest.pattern.length;
    if ((longer > 0 || (longer === 0 && rule.allow)) && fits(rule.pattern, path)) longest = rule;
  }
  return longest.allow;
}

/**
 * Whether a path starts as the pattern says, where a star stands for anything and a `$` for the end. It
 * looks for the parts one after the other and never goes back.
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
