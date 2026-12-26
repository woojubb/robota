# Finishing what the test repairs left: protocol for a session (2026-12-26)

The programme of woojubb/robota#5500 is closed and on `main`. What it left is ONE issue, woojubb/robota#5732. The
owner asked on 2026-12-26 to finish all of it, merge it and take it to completion, the release included: the SDK
packages, the move of the command line's pin, and the command line's own release. The coordinator (the session that
started you) owns the issue's body, the promotions to `main`, the release and the pin move.

Your session owns the lines and the files its brief names, nothing else. Other sessions work at the same time in
their own worktrees on the neighbouring lines.

## The briefs

`remainder-briefs/<area>.md` in this folder are scout reports made by reading the tip of `develop` (1c73c5c99): for
each open line whether it is still true, the exact places, the smallest correct change, the cases, what needs a
release, and decisions with a recommendation. They were made by reading, with almost nothing run.

1. Read your brief whole, then the code. Confirm each claim before you build on it.
2. **A recommendation in the brief is the decision**, unless the code argues against it. If it does, say so to the
   coordinator in one message with the evidence BEFORE you build the other way, and go on with your other lines.
3. A line that turns out to be done, or rightly left as a stated limit, is closed by saying where the code or the
   document states it (file and line). That is a result, not a failure.

## Rules that bind every change

- `AGENTS.md` of the repository, in particular: one place decides a fact; no legacy compatibility, shims or staged
  removals; a test's result changes only when the code under test changes (an event, a returned promise, a clock or
  another seam the test controls; never a guessed duration, a retry, a longer timeout or a skip); code, tests, commit
  messages and file names carry no issue or pull request numbers; repository text is English and names no other
  vendor's product; `docs/SPEC.md` holds only what code cannot tell and a changed contract REWRITES its sentence.
- A sentence about a whole kind ("every write", "no command", "all limits") was found false in five reads in a row
  of the last batch. Say what a test proves; introduce the rest with "among them".
- The protocol of the earlier programme still holds where this file says nothing else: `../README.md`, points 3 to 8
  (read before you change, the repair, evidence, published packages, pull requests, a red job), 11 (machine and
  accounts), 13 (CI is the bottleneck) and 14 (ONE reader of pull request state: wait by reading `../pr-status.json`,
  call `gh` only to act).
- Subagents and reviewers run on Opus (`model: 'opus'`) until 2026-12-26 23:00 KST; the higher model is at its usage
  limit until then. Every subagent brief, reviewers included, forbids `docker` and `ssh`, forbids broad test runs,
  and gives the subagent its own scratch subdirectory.
- Run only the test files you changed, once, and the package's typecheck; eslint and prettier on changed files. Never
  two heavy runs side by side: seven other sessions share this machine. CI runs the suites.
- No paid model call. No `npm publish`. No tag. No promotion to `main`. No edit of a `package.json` pin of an SDK
  package or of `pnpm-lock.yaml` (the pin move is the coordinator's).

## Changesets

- A changed SDK package needs a changeset. **Level:** `minor` when the contract of an exported port changes (a new
  exported name or option, a removed export, a changed promise of an exported function, also when only its doc
  comment states the new promise); `patch` otherwise.
- `packages/agent-cli` and `packages/agent-local-host` (private, bundled into the command line) get their own
  changeset file. **Never name `@robota-sdk/agent-cli` or `agent-local-host` in the same changeset file as an SDK
  package**: the SDK release holds the command line's changesets out, and the tool cannot take half a file.
- When a pending changeset already describes the behaviour you change, rewrite its sentence instead of adding a
  second file that contradicts it.

## What reaches the command line when

`agent-cli`, `agent-local-host`, `agent-gui-web`, `apps/agent-app` and the two provider modules pin PUBLISHED SDK
versions. An SDK source change reaches them only after the release and the pin move. `agent-local-host` itself is a
workspace dependency of the command line: its own source takes effect at once, but it cannot use an SDK name that
the pinned version lacks. A line that needs the new SDK in the command line is NOT yours unless your brief says so;
write the SDK half, complete in itself, and name the command-line half in your report.

## Pull requests

- Branch from a freshly fetched `origin/develop`. Small pull requests, one concern each; several small notes of one
  package may share one. Body: outcome, why, the change, what was checked, and `Part of #5732`.
- Before the last push, merge `origin/develop` if it moved under files you touch. Shared files are named in your
  brief with who else edits them.
- `pr-review-reviewer` reads the completed diff against the line's outcome; its verdict goes on the pull request with
  the head SHA and its `ACTIONABLE FINDINGS:` line. Ask it for a mutation check of every new case (does the case fail
  on the very defect it is for?). Resolve MUST and SHOULD; have affected fixes read again.
- **Windows.** Ordinary pull request CI skips the Windows leg of the SDK suites and of `agent-cli`. For a change
  whose cases depend on pipes, paths, signals, consoles or process ends, dispatch every suite on macOS and Windows on
  your final head before the merge: `gh workflow run native-windows-ci.yml --ref <your branch>` (about 35 minutes;
  it checks out the dispatched commit), find the run once with `gh run list --workflow native-windows-ci.yml --branch
  <branch> --limit 1`, and read it with `gh run view <id> --json status,conclusion` no more often than every five
  minutes. A green run on an older head does not count.
- Merge with `gh pr merge <n> --merge --match-head-commit <full sha>` when `../pr-status.json` shows SUCCESS and
  CLEAN for that head; confirm MERGED with one `gh pr view <n> --json state`; delete the head branch locally and on
  the remote.

## When you are done

End your last turn with a report the coordinator can act on without opening your session:

1. Each line of your brief: merged (pull request number, merge commit), or closed as done or as a stated limit (where
   it is stated), or left (the measured reason; never "ran out of time").
2. Every decision you took differently from the brief, with the evidence.
3. Every changeset you added or rewrote: file, packages, level.
4. What your change leaves for the command line after the pin move, exactly (file, function, what to delete or add).
5. Anything you found beside your lines that is wrong at the tip, verified, not repaired.
