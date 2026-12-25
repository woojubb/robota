import { describe, expect, it } from 'vitest';

import { splitCommandSegments } from '../command-segments.js';

describe('a shell comment in a command line', () => {
  it.each([
    ["git status # '\ntouch ran #'"],
    ["git status # it's\ntouch ran"],
    ['git status # "\ntouch ran'],
    ['git status # `\ntouch ran'],
    ['git status # $(\ntouch ran'],
    ["# it's\ntouch ran"],
    ["true;# it's\ntouch ran"],
    ["true &&\n# don't\ntouch ran"],
    ["true\t# it's\r\ntouch ran"],
    ['true # one\'s\n# two"s\ntouch ran'],
    ["(true) # it's\ntouch ran"],
    ["echo a \\\n# it's\ntouch ran"],
    ["true # it's \\\ntouch ran"],
    ["echo $(true # it's\n) ; touch ran"],
    ["echo `# it's\ntouch ran`"],
    ["echo `ls # it's`; touch ran"],
    ['git status "$(echo a # 5" wide\necho b)"; touch ran'],
    ['git status "$(true # say "hi\n)"; touch ran'],
    ['git status "`true # a " b\n`"; touch ran'],
  ])('hides no command that follows it: %j', (command) => {
    expect(splitCommandSegments(command)).toContain('touch ran');
  });

  it('adds nothing when no line follows it', () => {
    expect(splitCommandSegments('git status # touch x')).toEqual(['git status # touch x']);
    expect(splitCommandSegments("git status # it's")).toEqual(["git status # it's"]);
  });

  it('takes no line of a commit message with a heading for a command', () => {
    const command = `git commit -m "$(cat <<'EOF'\n# Don't\n\ntouch b is denied\nEOF\n)"`;
    expect(splitCommandSegments(command).some((segment) => segment.startsWith('touch'))).toBe(
      false,
    );
  });

  it('names a command once that both readings see', () => {
    expect(splitCommandSegments('git status # note\ntouch ran')).toEqual([
      'git status # note',
      'touch ran',
    ]);
  });

  it.each([
    "echo a#b'\ntouch x'",
    "echo '# \ntouch x'",
    'echo "# \ntouch x"',
    "echo \\#'\ntouch x'",
  ])('is not seen in text that only looks like one: %j', (command) => {
    expect(splitCommandSegments(command)).toEqual([command]);
  });

  it('takes away nothing the line holds for a shell that has no such comment', () => {
    // cmd runs both commands; `#` is a character of the first one's arguments there.
    expect(splitCommandSegments('dir # & touch ran')).toEqual(['dir #', 'touch ran']);
  });

  it('reads a long run of comments in one pass', () => {
    const command = `${"# it's\n".repeat(50_000)}touch ran`;
    const startedAt = performance.now();
    expect(splitCommandSegments(command)).toContain('touch ran');
    expect(performance.now() - startedAt).toBeLessThan(5_000);
  });
});
