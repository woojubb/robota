# Self-development handoff

This branch is the single portable checkpoint for the paused self-development goal. It contains the source fix and changeset from the open source PR, plus the independent reproduction scripts in `verifiers/`. It is a handoff branch, not a request to merge these handoff notes into the product. The tracking issue is https://github.com/woojubb/robota/issues/5400.

## Copyable start prompt

> Continue the paused Robota self-development goal from https://github.com/woojubb/robota/issues/5400 and `origin/handoff/robota-self-development-5400`. Read `AGENTS.md`, `VISION.md`, this file, the tracking issue's living status comment, the source PR, and the worktree dependency workflow before acting. Preserve all existing branches and uncommitted work. Verify current remote refs and CI rather than assuming the recorded state is still current. Finish the source fix through review, CI, `develop`, `main`, and back-merge; then deliver the SDK and CLI releases required for installed-CLI acceptance. Run the independent verifiers and the full goal acceptance, including a second distinct blind Robota task and a non-Robota task. Record agent versus operator actions, exact heads, cost, limitations, and evidence on the living issue comment. Follow repository release and security rules. Do not treat this handoff branch itself as a product PR.

## Recorded state at pause

- Source PR: https://github.com/woojubb/robota/pull/5402, open against `develop`, head `bd7faba1ed3adcd321b0df60a4972309abf5d3d6`, branch `fix/goal-signal-execution`.
- Source commits: `7ca6f9ffc27b5031ee0de084cebbef11a4d9edb4` (Robota-authored logic and tests, operator-applied mechanical formatting) and `bd7faba1ed3adcd321b0df60a4972309abf5d3d6` (SDK patch changeset). This handoff branch descends from both.
- Independent reviewer: https://github.com/woojubb/robota/pull/5402#pullrequestreview-6453138290 reviewed the exact source PR head and reported `ACTIONABLE FINDINGS: 0`. The GitHub review is a comment because the owner account cannot approve its own PR.
- CI: https://github.com/woojubb/robota/actions/runs/50973195257 was in progress at the last read. https://github.com/woojubb/robota/actions/runs/50973195291 completed successfully. Read their current conclusions before merging.
- The source PR is not merged. Neither `develop` nor `main` contains this fix at pause. No SDK or CLI was published for it. The tracking goal remains open.

## Demonstrated behavior and limits

Released CLI 4.2.4 with Anthropic `claude-sonnet-4-6` investigated the first real repository bug and authored the source and tests in a dedicated worktree. The operator supplied the symptom and reviewer findings, ran independent checks, applied Prettier, committed, and opened the PR. Four bounded invocations made five model turns and 106 tool calls at an estimated model cost of $4.1942. The agent did not run shell checks, make commits, or open a PR: its restricted worktree denied shell and network tools. Thus one agent-authored patch is proven, but an autonomous end-to-end development cycle is not.

The fix only accepts an executed goal completion report and pairs tool calls and results in order when IDs repeat. Independent pre-fix runs reproduced false success for malformed, denied, and reused-ID completion reports. After the fix, all three counterexamples and a valid-completion control passed. Focused tests passed 34/34; the affected interface and framework packages passed typecheck and lint; changed-file formatting and repository language checks passed. The source CLI verifier in `verifiers/` still observes the old published framework SDK through the CLI's pinned dependency. It can pass only after an SDK release and CLI pin adoption. These are historical checks, not a substitute for checking the final released artifacts.

## Reproduce on another computer

1. Clone the repository and fetch all refs. Check out the handoff branch to inspect the checkpoint. Create separate worktrees for any further implementation; preserve the source PR branch.
2. Read `AGENTS.md`, `VISION.md`, `.agents/skills/release/SKILL.md`, and `/Users/jungyoun/.local/share/worktree-deps/AGENT-WORKFLOW.md` when that local workflow is available. Use the repository-pinned pnpm and scoped dependency installs. On a host without that local tool, follow the repository's package-manager pin without copying this computer's generated dependencies.
3. Run the source verifier and reused-ID counterexample from a checkout with the changed packages installed:

   ```sh
   pnpm exec tsx --conditions=source handoff/self-development/verifiers/verify-goal-signal.ts
   pnpm exec tsx --conditions=source handoff/self-development/verifiers/verify-reused-tool-id.mts
   ```

4. After the SDK and CLI pin are delivered, run the source CLI verifier from a checkout with CLI dependencies installed, and also test the installed CLI binary:

   ```sh
   for scenario in invalid denied valid; do
     pnpm exec tsx --conditions=product-source handoff/self-development/verifiers/verify-goal-cli.ts "$scenario"
   done
   ```

   The script uses a scripted provider, synthetic trusted project, and disposable home. It does not exercise a live provider. Run installed-binary and live-provider acceptance separately with a disposable home and real permission boundaries.

5. Workspace trust is intentionally terminal-only. The user must grant trust on the *new* machine for its own checkout; never copy a trust record, token, or provider credential. The original run used `--safe-mode --restricted-workspace`, so it did not prove full project-aware operation. An invalid local Claude hook file was bypassed with `PRODUCT_SHARED_USER_SETTINGS='[]'`; do not assume the new machine needs this override.

## Remaining delivery sequence

1. Check the source PR's current exact head, CI, and reviewer evidence. Resolve any new failures, merge to `develop`, promote to `main` through a PR, and back-merge under `AGENTS.md`.
2. Release the interface and framework SDK patch versions using the repository release skill, exact main/tag alignment, trusted npm publication, and registry verification. The changeset plans both packages; determine the actual next versions from current registry and changesets.
3. Create a separate CLI SDK pin adoption PR using `node scripts/product/adopt-sdk-pins.mjs --apply`, its CLI patch changeset, focused CLI wire/launcher tests, CI and independent review. Release the CLI through the repository gates. Recheck invalid, denied, valid and ordinary goal/prompt paths on the installed CLI.
4. Have the newly delivered Robota attempt a distinct, previously unseen repository task, with the same provider, call/budget limit and independent verifier as the previous release. A candidate is a denied non-signal tool call incorrectly counted as progress, preventing the goal no-progress guard from stopping at its configured limit. Verify the issue is still present and has no existing owner before filing or assigning it. Then run a non-Robota repository task under that repository's own instructions and verifier.
5. Keep the tracking issue open until the complete repeatable cycle, comparison, and non-Robota proof are documented. Update its single living status comment after each meaningful step. Do not infer completion from model prose.

## Worktree and branch preservation

The original machine held `/private/tmp/robota-5401` for the source PR, `/private/tmp/robota-5400` for initial planning, and `/private/tmp/robota-5400-handoff` for this checkpoint. Those paths are historical only. Both source worktrees were clean when the handoff began. No credentials or local settings are stored in this branch. The user requested work to stop after this checkpoint; leave remote CI to complete without merging or publishing in the paused session.
