# Brief: rehearse the SDK release and the pin move before anything is published (2026-12-26)

## Why

The SDK release is not reversible: a published version is never replaced. The command line (`packages/agent-cli`)
and the other product modules pin PUBLISHED SDK versions, so their source has never been built against the SDK
source that is about to be released. If the pin move then finds an SDK defect, a second SDK release is needed. So
the end state is run once now, on a copy, with packed tarballs behind a stand-in registry, and everything it shows
is repaired before the release.

## What exists

- The recipe: `handoff/tools/rehearsal/README.md` with
  `cutover-registry.mjs` (a stand-in registry that answers as the public one does and adds each packed tarball as the
  newest version of its package). The recipe was written for the release before last: its step 8 names a check that
  no longer exists. The release steps that hold now are in `.agents/skills/release/SKILL.md` at the tip
  (`pnpm run version` with the changesets of the command line and of the private packages it bundles moved aside;
  `pnpm release:check` in a generated product workspace). Follow the skill where the two differ, and write down each
  difference.
- What the merged units left for the pin move, in their own words:
  `handoff/notes/pin-move-collected.md`.
  A scout's reading of the lines that belong to the pin move, with files and proposed changes:
  `.../remainder-briefs/pin-move-set.md` (written before the last 40 merges: the code at the tip decides).
- A prepared commit for one of them: `origin/fix/settings-rule-removal-runs-the-command` (one commit; the Settings
  screen deletes a permission rule by running the command, which the released `agent-product` has from this release
  on).
- The version plan expected at the tip (from the pull request that prepared the release side): 21 or 22 SDK
  packages, none crossing a major, among them `agent-core` 3.7.0, `agent-framework` 3.8.0, `agent-product` 4.1.0,
  `agent-transport` 4.3.0; `agent-roundtable`, `agent-organization` stay.

## Limits for everyone

- Nothing is published, tagged or dispatched. No `npm publish`, no `gh workflow run`, no `docker`, no `ssh`.
- The copy lives under `<scratch>/rehearsal/` only. The stand-in registry
  listens on 127.0.0.1 and is stopped at the end (say its process id and that it is gone).
- Every heavy step runs ONCE in the foreground; a failure is investigated on the failing file, not by rerunning the
  whole step. Say how long each step took.
- Every run of the command line or of its tests keeps `HOME` and `PRODUCT_USER_STATE_DIR` disposable (the shared
  vitest base does this for suites; a manual run of the CLI gets its own temporary directories).
- No paid model call: the wire replay and the suites use recorded or scripted providers; do not run anything that
  needs a real key.
