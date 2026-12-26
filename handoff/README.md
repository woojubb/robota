# Handoff: what is left after the SDK release of 2026-12-26

This directory exists only on the branch `handoff/pin-move-and-cli-release`. It is a working record for whoever
continues on another machine, not a part of the product: the branch is never merged as it is (its notes name
tracker numbers, which the repository's text check refuses). The living status is issue #5732; this file says how to
go on from the code.

The branch is `develop` at `f92a768f4f9c` plus two kinds of commits:

1. `bb295e637a55..fe4f99d0760f`: the product's part of the pin move (seven commits, see "1. The pin move"). Cherry-pick
   these into the real pull request.
2. The last commit: this directory.

## Where things stand

- `main` is `00e2ae862f50`; `develop` is `f92a768f4f9c` and contains `main`.
- **SDK release: done for 21 packages.** Each published SDK package now names its siblings at exact versions. On npm
  and `latest`: agent-core 3.7.0, agent-executor 3.3.0, agent-framework 3.8.0, agent-interface 3.7.0, agent-keyring
  3.3.0, agent-mcp 3.4.0, agent-os 3.5.0, agent-plugin 3.4.0, agent-product 4.1.0, agent-provider 3.6.0,
  agent-remote-pairing 3.4.0, agent-roundtable-robota 3.5.0, agent-session 3.7.0, agent-session-analytics 3.3.1,
  agent-subagent-runner 3.4.0, agent-telemetry-otel 3.3.1, agent-tools 3.4.0, agent-transport 4.3.0,
  agent-ui-terminal 3.5.0, agent-ui-web 3.5.3, product-config 3.2.3. Unchanged: agent-organization 3.2.1,
  agent-roundtable 3.4.1. Tags: `sdk-bad204b0bf38` (first run, ten packages, then stopped) and `sdk-00e2ae862f50`
  (second run, eleven packages, receipt).
- **`@robota-sdk/agent-roundtable-acp` was held back** at 0.1.0 (see "3. agent-roundtable-acp").
- **`@robota-sdk/workflows` 0.0.10 is on npm** under the tag `next` (`latest` is still 0.0.7). The command line still
  pins 0.0.9.
- The command line (`@robota-sdk/agent-cli`) is still 4.4.0 on the OLD SDK pins. Its 39 or so pending release notes,
  those of the private packages and of the desktop app wait for its release.

## What is left, in this order

### 1. The pin move (one pull request into `develop`)

The product modules pin published SDK versions, so they have not been built against the released SDK in CI yet. A
rehearsal on a copy behind a stand-in registry did it once (`notes/rehearsal-results.md`): with the seven commits
below, the command line's whole suite passed on the moved pins (4,569 cases), and no SDK defect was found. The
released versions differ from the rehearsed ones only in four numbers (agent-session, agent-keyring, agent-os,
agent-remote-pairing got a minor instead of a patch; same code).

Steps:

1. Branch from `develop`. `git cherry-pick bb295e637a55^..fe4f99d0760f` (the seven commits):
   - the Settings screen deletes a permission rule by running `/permissions remove` (closes issue #5702);
   - the closing device mesh does not wait for its relay (`void`), since a relay's `close()` returns a promise now;
   - a test fixture gets the `request` every job has (the subagent runner reads its time limit first);
   - the host's limits (`brokerTimeoutMs` with 0 kept, `subagentReadyTimeoutMs`, `linkHandshakeTimeoutMs`) are
     checked with `requireTimerLimit` under their own names;
   - the two MCP settings (`mcp.callTimeoutMs` 1 to 2147483647, `mcp.autoBackgroundMs` 0 to 2147483647) are bounded
     where they are read;
   - a release note: MCP servers are approved once more after the upgrade;
   - comments that waited for the pins.
   None of them compiles on the old pins (`requireTimerLimit` is not in the pinned agent-core): that is expected.
2. `node scripts/product/adopt-sdk-pins.mjs --apply` (moves the pins of agent-cli, agent-local-host, agent-gui-web,
   the two provider modules, the desktop app and the examples, and regenerates the lockfile), then install.
3. The workflow artifact: move `@robota-sdk/workflows` in `packages/agent-cli/package.json` (devDependencies) from
   0.0.9 to 0.0.10 with the lockfile, and the first paragraph of `vendor/robota-workflows/README.md` (version, and
   the integrity `sha512-0TkS+NkiS67XGjlJgVJH2xvU578aPZL5gFg7b2hqbskKHcnl8EzqH4/g0G4rDhyd39464zDq2bPnZvvMQqubqQ==`,
   which is what the registry reports for 0.0.10). Its peers are still `^3.3.0` and admit the released versions; its
   imports from the SDK are the same as those of 0.0.9. `scripts/product/generate-workspace.mjs` refuses a product
   workspace whose pinned versions the peers do not admit, so generating one is the check.
4. In `packages/agent-cli`: typecheck, eslint from the repository root, build, `vitest run` (it includes the wire
   replay and the launcher test). Then the pull request's CI, and the Platform suites once on the final head
   (`gh workflow run native-windows-ci.yml --ref <branch>`, about 35 minutes), because the Bun and Windows builds have
   not seen the moved pins.
5. Review by `pr-review-reviewer`, verdict on the pull request with the head and its `ACTIONABLE FINDINGS` line,
   merge, delete the branch.

In the separate workflows repository a receipt pull request for 0.0.10 is still owed (Markdown only, modelled on the
one for 0.0.9: `docs/integration/npm-0.0.10.md` and a line in the README): published 2026-12-26 under `next`, shasum
`c5302f5531de8f0b29dc2f3fdb5c5d95b99c1966`, SHA-256 of the tarball
`26ff27c728ff9b445ceabe47014f942b5cb4bb325718133167d2fccf39a539e1`, 1,687,841 bytes, 127 files, built from that
repository's `main` at `5b89d1225b`.

### 2. What waits for the moved pins (ordinary pull requests afterwards)

Each is small; `notes/pin-move-collected.md` has the units' own words, `notes/pin-move-set.md`,
`notes/handshake-and-owner-links.md`, `notes/session-shutdown-and-worktree.md` and `notes/limits-to-timers.md` the
readings behind them. The open lines of issue #5732 ("After the pin move") are the list of record.

- `packages/agent-cli/src/modes/session-shutdown.ts` drops its own race and constant and calls the framework's
  `shutdownSessionBounded`; `serve-mode.ts` passes `shutdown` to the runtime host.
- `user-local-direct-command.ts` deletes `takeFormat` (the product package returns `format`).
- `agent-local-host`: `openRegisteredOwnerLink` and `openRegisteredSpawnerLink` hand the caller's deadline to the
  transport; the nine test files that state the ten seconds give their own limit; `answerHandedOverSpawnerPair`
  passes `onFailure`; `RuntimeCustody` checks its two limits in its constructor with the shared check; the broker
  validates its limit before it opens the socket; `secure-runtime-startup.ts` writes its refusal so that it cannot
  be lost (first measure whether it can).
- `agent-cli` devices: why a link ended (`link.closeCause`, `stalled`) in `device-mesh-host.ts`, `mesh-messaging.ts`
  and `mesh-files.ts`, through the one function `describeLinkEnd`.
- `composeMcpClientForStartup` takes the start limit of an MCP session from its host.
- Tests: `subprocess-trace-propagation`, `subagent-project-fork` and `subagent-ready-limit-of-the-host` follow the
  new SDK's events; `helpers/followed-children.ts` then has no user and goes; the Windows skip in
  `packages/agent-ui-terminal/src/__tests__/pty/session-attach.ptytest.ts` goes after a measurement on windows-2025.
- Two pending release notes of `agent-local-host` (`native-owner-deadline.md`,
  `one-deadline-for-a-runtime-operation.md`) get their sentences rewritten to what holds then.

`tools/workflows/lanes.js` is the workflow that did the 60 or so pull requests of this work: per lane, one unit at a
time is implemented in its own worktree, reviewed, repaired, checked and merged. Its header and the unit fields
(`key, title, branch, packages, briefs, lines, extra, shared, override, windows, existing`) say how to call it; it
reads briefs from a notes directory and pull request state from `pr-status.json`, which `tools/pr-status.py` writes
(one reader for all sessions; run it from inside the checkout). Its paths are placeholders here: set them first.

### 3. `agent-roundtable-acp` 0.1.1

The publishing run stopped at this package twice with `ENEEDAUTH`: the registry lists a trusted publisher for it
(`npm trust list` shows `publish.yml`, `woojubb/robota`, environment `npm-publish`), but it is not in force: the
package's only versions were uploaded by hand and the entry was never validated by an upload. Other packages of the
same run went up through the same trusted publishing.

Only the owner can repair it, signed in to npm, each command approved in the browser (the address npm prints is
valid for about five minutes; npm does not wait for the approval unless it runs in a terminal):

```bash
npx --yes npm@^11.15.0 trust revoke @robota-sdk/agent-roundtable-acp --id=b10da3a8-743c-4f3e-8f50-8499332ea975
```

```bash
PRODUCT_PACKAGE_SCOPE=@robota-sdk PROJECT_REPOSITORY_URL=https://github.com/woojubb/robota bash scripts/publish/configure-trusted-publishers.sh @robota-sdk/agent-roundtable-acp
```

Then an SDK release that carries it: its release note is pending (`.changeset/roundtable-acp-names-exact-siblings.md`,
patch, gives 0.1.1; the number was never used). A new entry is validated by its first upload, so release soon after
registering. Until then the published 0.1.0 still names its two siblings by a range. Nothing depends on this package
and the command line does not pin it.

### 4. The command line's release (4.5.0)

After 1 and 2. Follow `.agents/skills/release/SKILL.md`: read `develop` since `main` together first (the three reads
of this release are the model: `tools/workflows/promotion-read.js`), one release pull request, the installed-CLI
acceptance, `main` frozen until the `resolve` job of the image workflow has passed. For the release notes: MCP
approvals have to be given again once after the upgrade.

### 5. Decisions that wait for the owner

- `latest` of `@robota-sdk/workflows` is 0.0.7, whose peer ranges refuse the current SDK; 0.0.10 is under `next`.
- Whether the SDK versions published before this release, which name a sibling by a range, are deprecated.
- Whether the workflow artifact declares the SDK versions it was tested with instead of a caret range (it would then
  need a release with every SDK release), and trusted publishing in its repository.

### 6. Close

Issue #5702 closes with the pin move; issue #5732 when every line is done or moved to a new issue that lists only what
remains.

## What this release taught (not written anywhere else in the repository)

- **A listed trusted publisher can be out of force.** For a package whose last version a person uploaded, treat the
  publisher as missing until it is registered again; `npm view <package> _npmUser` naming a person is the alarm.
- **One failing package blocks every later wave**, also on a resume: the run uploads a wave only when the one before
  it is complete. The way out that needed no owner was to take the package's version back to the published one in a
  pull request into `main`, tag the new commit and dispatch again; the second run uploaded what the registry lacked.
  A refused upload uses no version number.
- **The run on a hosted runner**: preparation takes about two minutes; it lists what it will upload (read it from the
  job log, `gh api repos/woojubb/robota/actions/jobs/<id>/logs --allow-escape-sequences`, and compare with the plan
  before approving); the approval is `POST .../actions/runs/<id>/pending_deployments` for the `npm-publish`
  environment; the upload of eleven packages with the registry wait and the receipt took about six minutes. A
  resume recognises uploaded versions by their integrity once the registry serves them (one to eight minutes).
- **The release's own receipt** covers only what its run uploaded: the ten packages of the first run are named there
  by version only.
- **During the half-way state** the registry served new `agent-core`, `agent-tools`, `agent-interface` beside the
  previous `agent-framework` and `agent-session`; that mixed set installed and loaded.

## The notes

| file | what |
| --- | --- |
| `notes/PROTOCOL.md` | the rules every implementer of this work followed |
| `notes/pin-move-collected.md` | what each merged unit left for the pin move, in its own words |
| `notes/pin-move-set.md` | a reading of the lines that belong to the pin move, with files and proposed changes |
| `notes/pin-move-rehearsal.md`, `notes/rehearsal-results.md` | the rehearsal: how, and what it showed |
| `notes/handshake-and-owner-links.md`, `notes/session-shutdown-and-worktree.md`, `notes/limits-to-timers.md` | the readings behind the lines of section 2 |
| `notes/last-read-before-the-release.md` | the third read of the release, with its eleven recorded notes |
| `tools/workflows/` | the lanes workflow, the promotion read and the rehearsal as they were run |
| `tools/rehearsal/` | the stand-in registry and its recipe |
| `tools/pr-status.py`, `tools/counts.sh`, `tools/verdicts.py` | one reader of pull request state; the counts of circumstance-dependent test patterns between two commits; a check that every merged pull request has a verdict at its head |

Paths of the machine this was written on are replaced by placeholders (`<repo>`, `<scratch>`, `<workspace>`).

Two branches were folded into this one and deleted: `chore/product-part-of-the-pin-move` (tip `6095d99ad7d8`) and
`fix/settings-rule-removal-runs-the-command` (tip `23d71385c8`, one commit, which is the first of the seven here).
