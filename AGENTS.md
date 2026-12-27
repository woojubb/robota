# AGENTS.md

Robota — a TypeScript agent monorepo. Read [VISION.md](VISION.md) at the start of every development task; use its guiding question when choosing direction or assessing changes.
Architecture: [ARCHITECTURE.md](ARCHITECTURE.md). `**/docs/SPEC.md` holds only what the code cannot tell: Purpose,
Contract (the intent of its guarantees), Invariants, Non-goals, Design decisions with reasons. Most changes leave it
untouched. Never write what code or tests show (listings, inventories, orders, limits, steps), issue numbers, stages
or dates; when the contract changes, rewrite the existing sentence instead of appending a paragraph.

## Workflow

- The repository is global: code, tests, docs, commits and GitHub artifacts are English. Korean lives only in the localization
  data listed in `scripts/harness/check-repository-language.mjs` (`pnpm lint` enforces it); the user's language is for conversation only.
  Code, tests and messages carry no backlog IDs, issue or PR numbers or stage labels (the same check enforces it): write the reason, not the ticket.
  Recorded research states the pattern or finding, never another vendor's product name.
- Before proposing or starting work, check open issues, PRs, branches, issue comments and parallel sessions for scope and ownership. For every substantial feature request, including one made in chat, reuse a matching issue or open one before development. Verify the author is repository owner `woojubb`. Stop immediately on any other author. Group related findings from a session in one issue.
- Start from that issue and freshly fetched `origin/develop`. Before coding, research current behavior, prior decisions and relevant primary sources. Record findings, outcome, acceptance, design and risks in one issue comment. Revise decisions only on new evidence. Use the pstack plugin during implementation, choosing the skill that fits the task.
- Commit and push each meaningful step. Edit that comment in place with branch, PR, progress, remaining work and open decisions. Deliver small, independently verifiable PRs, one issue per PR. Close verified work with PR and commit evidence and track any remainder in one new issue.
- Merge through a PR with green CI and [`pr-review-reviewer`](.claude/agents/pr-review-reviewer.md) approval of the completed diff, posted on the PR with the head SHA and its `ACTIONABLE FINDINGS` line. Resolve MUST/SHOULD;
  re-review affected fixes, not approved work without new evidence. Wait for CI in a bounded foreground command (`gh pr checks <n> --watch`) and act on the result in the same turn. Then merge; never push to `develop` or `main` directly.
- After merging a PR, delete its local and remote head branches without asking (never `develop` or `main`); ask only when a concrete reason to retain the branch needs the owner's decision.
- A product slash command or skill that is added or changed carries a description written for the model (what it
  does, when to use it, what it returns) and a deliberate, tested choice of model invocation: what the model should
  run on its own is model-invocable and described so it is picked at the right moment. Trust, credential and
  permission-widening actions stay user-only; a failure that needs such an action names the command to suggest.
- A task is finished only when its change is on `main`, not `develop`. After a PR merges into `develop`, promote `develop`
  to `main` through a PR (branch from `develop` with `main` merged in; no version bump, tag or publish) and back-merge
  `main` into `develop`, every time and without asking, except while a release freezes `main`; report done only when
  `origin/main` contains the work. A release (one release PR from `develop` to `main`, version bumps, npm publish) is a
  separate request: [.agents/skills/release](.agents/skills/release/SKILL.md).

## Checks

During implementation, check each meaningful behavior early with a fast, focused check; isolate failures and group fixes before pushing to rerun long CI. Keep final PR CI focused on integration. For CLI runtime changes, CI runs the source CLI through the [CLI wire replay](packages/agent-cli/src/__tests__/cli-wire-replay.test.ts) on the workspace SDK and the [launcher test](packages/agent-cli/src/__tests__/dev-launcher.test.ts) on the pinned SDK (session startup, a normal prompt, a slash command); run the affected one as the focused check and cite the CI job in the PR. Keep HOME and PRODUCT_USER_STATE_DIR disposable in every CLI check. Run each verification once and repeat it only to investigate a failure; do not run heavy suites in parallel on one machine. Before a long cycle (release, publish, a chain of PRs), check every prerequisite that could force a second pass, then run it once.

A test's result changes only when the code under test changes. It follows an event, a returned promise, or a clock or other seam the test controls; it never depends on a guessed duration, the order of events it does not control, the machine's speed, the wall clock, a network or machine it does not control, another test or its leftovers, the platform it happens to run on, or chance. When the product gives a test nothing to follow, add that seam to the product; a retry, a longer timeout or a skip is not a repair.

## Non-obvious facts

- The owner works on both macOS and Linux; shell commands must be portable or check `uname -s`.
- `.agents/skills/` in product code is a product feature (Robota loads a user project's skills), not this harness.
- This repository pins pnpm 10.34.9. Use the external `worktree-deps` workflow for scoped local installs and completed-worktree cleanup.

## Ask first

npm publish (unless the owner asked for the release), release tags, deleting remote branches other than
merged PR heads covered above, changing CI permissions or repository settings, anything touching secrets.

Decide scope, split, order and naming on the issue or PR with reasons. Do the work yourself. Ask only for credentials, OTP, 2FA or the items above, with a reasoned recommendation.

## Keeping the harness small

Delete obsolete checks, scripts and instructions before adding to the harness. A harness change must reduce
total lines and required work; a necessary exception needs a reproduced failure and the owner's decision.
Reuse existing CI and release evidence.
