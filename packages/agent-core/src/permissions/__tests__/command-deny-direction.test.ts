import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  clearRegisteredToolProfiles,
  evaluatePermission,
  matchesAnyPattern,
  registerToolPermissionProfile,
} from '../permission-gate.js';
import { decideByPolicy } from './policy-decision.js';

/**
 * The `command` matcher answers `no-match` for any argument carrying an
 * unquoted separator (`;` `&&` `||` `|` `&` newline) or a substitution (`$(` backtick `<(` `>(`).
 * That is the right answer on the ALLOW side: `Bash(git *)` must not bless `git status; rm -rf /`.
 *
 * The same matcher also evaluates the DENY list, and there the identical answer reads "not denied":
 * `deny: ['Bash(rm *)']` stopped seeing `rm -rf / ; echo done`, the invocation fell through to
 * `allow: ['Bash']` or to the mode policy, and `bypassPermissions` auto-approved it. Appending a
 * second command to slip past a deny entry is exactly what a deny list exists to stop, so these
 * cases pin the deny direction while the allow-side cases keep passing.
 */
beforeEach(() => {
  clearRegisteredToolProfiles();
  registerToolPermissionProfile('Bash', {
    argument: { key: 'command', kind: 'command' },
    riskClass: 'execute',
  });
});

afterEach(() => {
  clearRegisteredToolProfiles();
});

describe('the separator rule is an ALLOW-side rule only', () => {
  it('a deny pattern still matches when the command carries a separator', () => {
    const deny = { deny: ['Bash(rm *)'] };
    expect(evaluatePermission('Bash', { command: 'rm -rf /' }, 'bypassPermissions', deny)).toBe(
      'deny',
    );
    for (const command of [
      'rm -rf / ; echo done',
      'rm -rf / && echo done',
      'rm -rf / || echo done',
      'rm -rf / | tee log',
      'rm -rf / & echo done',
      'rm -rf /\necho done',
    ]) {
      expect(
        evaluatePermission('Bash', { command }, 'bypassPermissions', deny),
        JSON.stringify(command),
      ).toBe('deny');
    }
  });

  it('a deny beats a broad allow for a chained command, in every mode', () => {
    const lists = { allow: ['Bash'], deny: ['Bash(rm *)'] };
    for (const mode of ['default', 'acceptEdits', 'bypassPermissions', 'plan'] as const) {
      expect(
        evaluatePermission('Bash', { command: 'rm -rf / ; echo done' }, mode, lists),
        mode,
      ).toBe('deny');
    }
  });

  it('a deny matches the denied command wherever it sits in the chain, or in a substitution', () => {
    const deny = { deny: ['Bash(rm *)'] };
    for (const command of [
      'git status; rm -rf /',
      'echo hi && rm -rf /tmp/x',
      'echo $(rm -rf /tmp/x)',
      'echo `rm -rf /tmp/x`',
      'diff <(rm -rf /tmp/x) b',
      'echo "$(rm -rf /tmp/x)"',
    ]) {
      expect(
        evaluatePermission('Bash', { command }, 'bypassPermissions', deny),
        JSON.stringify(command),
      ).toBe('deny');
    }
  });

  it('a wildcard-free deny pattern also catches its command inside a chain', () => {
    expect(
      evaluatePermission('Bash', { command: 'echo hi; rm -rf /' }, 'bypassPermissions', {
        deny: ['Bash(rm -rf /)'],
      }),
    ).toBe('deny');
  });

  it('a deny sees a command that follows a shell comment holding a quote', () => {
    const deny = { deny: ['Bash(touch *)'] };
    for (const command of [
      "git status # '\ntouch ran #'",
      'git status # it\'s\ntouch ran',
      'git status # "\ntouch ran',
      'git status # `\ntouch ran',
      'git status # $(\ntouch ran',
      'git status #\'\ntouch ran',
    ]) {
      expect(
        evaluatePermission('Bash', { command }, 'bypassPermissions', deny),
        JSON.stringify(command),
      ).toBe('deny');
    }
  });

  it('a comment is not a command, and text that only looks like one is still a word', () => {
    const deny = { deny: ['Bash(touch *)'] };
    expect(
      evaluatePermission('Bash', { command: 'git status # touch x' }, 'bypassPermissions', deny),
    ).not.toBe('deny');
    expect(
      evaluatePermission('Bash', { command: 'echo a#b; touch x' }, 'bypassPermissions', deny),
    ).toBe('deny');
    expect(
      evaluatePermission('Bash', { command: 'echo "#"; touch x' }, 'bypassPermissions', deny),
    ).toBe('deny');
    expect(
      evaluatePermission('Bash', { command: 'echo \\#; touch x' }, 'bypassPermissions', deny),
    ).toBe('deny');
  });

  it('a deny sees the last command of a line whose comment-like text hid it', () => {
    const deny = { deny: ['Bash(touch *)'] };
    for (const command of [
      'echo ${x:- # }; touch ran',
      'echo ${x/ #/}; touch ran',
      'cat <<EOF\n# $(touch ran)\nEOF',
      'echo `ls # c`; touch ran',
      'echo a\r# ; touch ran',
      'echo a\v# ; touch ran',
      'echo a\f# ; touch ran',
      'echo a\u00a0# ; touch ran',
      'x=a; echo $(( #x )); touch ran',
      'Get-Date <# c #>; touch ran',
      'dir # & touch ran',
      "echo `# it's\ntouch ran`",
      "echo a \\\n# it's\ntouch ran",
      'echo "$(echo # it\'s\ntouch ran)"',
    ]) {
      expect(
        evaluatePermission('Bash', { command }, 'bypassPermissions', deny),
        JSON.stringify(command),
      ).toBe('deny');
    }
  });

  it('asks for a critical-path removal that is the last command of such a line', () => {
    for (const command of [
      'echo ${x:- # }; rm -rf /',
      'echo `ls # c`; rm -rf /',
      'echo a\r# ; rm -rf /',
      'x=a; echo $(( #x )); rm -rf /',
      'cat <<EOF\n# $(rm -rf /)\nEOF',
    ]) {
      expect(
        evaluatePermission('Bash', { command }, 'bypassPermissions', {}),
        JSON.stringify(command),
      ).toBe('approve');
    }
  });

  it('does not deny quoted text as a command, but asks when a deny cannot be ruled out', () => {
    expect(
      evaluatePermission('Bash', { command: 'echo "rm -rf /"' }, 'bypassPermissions', {
        deny: ['Bash(rm *)'],
      }),
    ).toBe('approve');
    expect(
      evaluatePermission('Bash', { command: 'ls -la' }, 'bypassPermissions', {
        deny: ['Bash(rm *)'],
      }),
    ).toBe('approve');
  });

  it('does not auto-approve shell-equivalent spellings of a denied command', () => {
    const permissions = { allow: ['Bash'], deny: ['Bash(cat .env)'] };
    const context = { resolveInWorkspace: () => '/workspace/.env', sandboxAutoApproved: true };
    for (const command of [
      "cat .e'n'v", 'cat ".env"', 'cat    .env', 'cat ./.env', 'c\\at .env',
      'env cat .env', 'command cat .env', '/bin/cat .env', 'cat -- .env',
      'cat $(printf .env)', 'c`at .env', 'CAT .env', 'nohup cat .env',
      'nice cat .env', 'timeout 5 cat .env', 'xargs cat .env',
    ]) {
      for (const mode of ['default', 'plan', 'bypassPermissions'] as const) {
        expect(evaluatePermission('Bash', { command }, mode, permissions, context), command)
          .not.toBe('auto');
      }
    }
  });

  it('does not let shell expansion or an uncertain quoted rule fall through to an allow', () => {
    for (const [command, deny] of [
      ['cat $SECRET', 'Bash(cat .env)'],
      ['cat .env', 'Bash(cat ".env")'],
    ] as const) {
      expect(
        evaluatePermission('Bash', { command }, 'default', { allow: ['Bash'], deny: [deny] }),
      ).not.toBe('auto');
    }
  });

  it('the background/subagent policy resolver denies a chained command too', () => {
    expect(
      decideByPolicy(
        'preapproved',
        'Bash',
        { command: 'rm -rf / ; echo done' },
        { taskAllow: ['Bash'], taskDeny: ['Bash(rm *)'] },
      ),
    ).toBe('deny');
    expect(
      decideByPolicy(
        'inherit-allowlist',
        'Bash',
        { command: 'git status && rm -rf /' },
        { parentAllow: ['Bash'], parentDeny: ['Bash(rm *)'] },
      ),
    ).toBe('deny');
  });

  it('the ALLOW side does not approve a line whose comment hides a second command', () => {
    for (const command of [
      "git status # '\ntouch ran #'",
      'git status # it\'s\ntouch ran',
      'git status # $(touch x)',
    ]) {
      expect(matchesAnyPattern('Bash', { command }, ['Bash(git *)']), JSON.stringify(command)).toBe(
        false,
      );
    }
  });

  it('the ALLOW side keeps the rule: a chained command is not blessed by `Bash(git *)`', () => {
    expect(
      evaluatePermission('Bash', { command: 'git status; rm -rf /' }, 'default', {
        allow: ['Bash(git *)'],
      }),
    ).not.toBe('auto');
    expect(matchesAnyPattern('Bash', { command: 'git status; rm -rf /' }, ['Bash(git *)'])).toBe(
      false,
    );
    expect(matchesAnyPattern('Bash', { command: 'git status' }, ['Bash(git *)'])).toBe(true);
  });
});
