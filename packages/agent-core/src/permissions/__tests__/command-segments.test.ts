import { describe, expect, it } from 'vitest';

import {
  hasShellComment,
  hasUnquotedCommandSeparator,
  splitCommandSegments,
} from '../command-segments.js';

describe('a shell comment', () => {
  it('ends at its newline, whatever quote it holds, so the next line is its own command', () => {
    expect(splitCommandSegments("git status # '\ntouch ran #'")).toEqual(['git status', 'touch ran']);
    expect(splitCommandSegments("git status # it's\ntouch ran")).toEqual([
      'git status',
      'touch ran',
    ]);
    expect(splitCommandSegments('git status # "\ntouch ran')).toEqual(['git status', 'touch ran']);
    expect(splitCommandSegments('git status # `\ntouch ran')).toEqual(['git status', 'touch ran']);
  });

  it('is not a command: its text is dropped from the segments', () => {
    expect(splitCommandSegments('git status # touch x')).toEqual(['git status']);
    expect(splitCommandSegments('git status # rm -rf / ; echo done')).toEqual(['git status']);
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
