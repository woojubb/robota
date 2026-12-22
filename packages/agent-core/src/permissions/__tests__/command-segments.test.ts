import { describe, expect, it } from 'vitest';

import {
  hasShellComment,
  hasUnquotedCommandSeparator,
  splitCommandSegments,
} from '../command-segments.js';

describe('a shell comment', () => {
  it('ends at its newline, whatever quote it holds, so the next line is its own command', () => {
    expect(splitCommandSegments("git status # '\ntouch ran #'")).toEqual([
      "git status # '",
      "touch ran #'",
    ]);
    expect(splitCommandSegments("git status # it's\ntouch ran")).toEqual([
      "git status # it's",
      'touch ran',
    ]);
    expect(splitCommandSegments('git status # "\ntouch ran')).toEqual([
      'git status # "',
      'touch ran',
    ]);
    expect(splitCommandSegments('git status # `\ntouch ran')).toEqual([
      'git status #',
      'touch ran',
    ]);
  });

  it('keeps its text as a possible command, so a deny rule still sees what follows a separator in it', () => {
    expect(splitCommandSegments('git status # touch x')).toEqual(['git status # touch x']);
    expect(splitCommandSegments('git status # rm -rf / ; echo done')).toEqual([
      'git status # rm -rf /',
      'echo done',
    ]);
  });

  it('starts only at a word boundary, outside quotes and unescaped', () => {
    expect(splitCommandSegments('echo a#b')).toEqual(['echo a#b']);
    expect(splitCommandSegments('echo "# x; touch y"')).toEqual(['echo "# x; touch y"']);
    expect(splitCommandSegments("echo '# x'")).toEqual(["echo '# x'"]);
    expect(splitCommandSegments('echo \\#x; touch y')).toEqual(['echo \\#x', 'touch y']);
    expect(hasShellComment('echo a#b')).toBe(false);
    expect(hasShellComment('echo "#"')).toBe(false);
    expect(hasShellComment('echo \\#')).toBe(false);
    expect(hasShellComment('ls # note')).toBe(true);
  });

  it('keeps the allow-side refusal for a separator or substitution inside the comment', () => {
    expect(hasUnquotedCommandSeparator('git status # a; b')).toBe(true);
    expect(hasUnquotedCommandSeparator('git status # $(touch x)')).toBe(true);
    expect(hasUnquotedCommandSeparator("git status # '\ntouch x")).toBe(true);
    expect(hasUnquotedCommandSeparator('git status # plain text')).toBe(false);
  });
});

describe('a line the shell reads as a command where the splitter took a comment', () => {
  it.each([
    ['echo ${x:- # }; touch ran', ['echo ${x:- # }', 'touch ran']],
    ['echo ${x/ #/}; touch ran', ['echo ${x/ #/}', 'touch ran']],
    ['cat <<EOF\n# $(touch ran)\nEOF', ['cat <<EOF', '#', 'touch ran', 'EOF']],
    ['echo `ls # c`; touch ran', ['echo', 'ls # c', 'touch ran']],
    ['echo a\r# ; touch ran', ['echo a\r#', 'touch ran']],
    ['echo a\v# ; touch ran', ['echo a\v#', 'touch ran']],
    ['echo a\f# ; touch ran', ['echo a\f#', 'touch ran']],
    ['echo a\u00a0# ; touch ran', ['echo a\u00a0#', 'touch ran']],
    ['x=a; echo $(( #x )); touch ran', ['x=a', 'echo $(( #x ))', 'touch ran']],
    ['Get-Date <# c #>; Remove-Item y', ['Get-Date <# c #>', 'Remove-Item y']],
    ['dir # & del x', ['dir #', 'del x']],
  ])('%j reports the command that runs', (command, expected) => {
    expect(splitCommandSegments(command)).toEqual(expected);
    expect(hasUnquotedCommandSeparator(command)).toBe(true);
  });
});

describe('a comment the shell does read as a comment', () => {
  it.each([
    ['echo `# it\'s\ntouch ran`', ['echo', "# it's", 'touch ran']],
    ['echo a \\\n# it\'s\ntouch ran', ['echo a \\\n# it\'s', 'touch ran']],
    ['echo "$(echo # it\'s\ntouch ran)"', ['echo "', "echo # it's", 'touch ran', '"']],
  ])('%j ends the comment at its newline', (command, expected) => {
    expect(splitCommandSegments(command)).toEqual(expected);
  });
});
