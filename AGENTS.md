# AGENTS.md

Robota is a TypeScript agent monorepo. Start every development task with [VISION.md](VISION.md). Use its guiding question to choose direction and assess changes.
`**/docs/SPEC.md` covers only what code cannot explain about purpose, contract, invariants, non-goals and design rationale.
Omit what code or tests show, issue numbers, stages and dates. When the contract changes, rewrite its sentence instead of appending a paragraph.

## Workflow

Use the pstack plugin for design, implementation and verification.

- Use English for code, tests, docs, commits and GitHub artifacts. Use the user's language in conversation. Korean belongs only in the localization data listed in `scripts/harness/check-repository-language.mjs`.
  Give reasons in code, tests and messages. Omit backlog IDs, issue or PR numbers and stage labels. Record research findings without other vendors' product names.
- Before proposing or starting work, check open issues, PRs, branches, issue comments and parallel sessions for scope and ownership. For every substantial feature request, including one made in chat, reuse a matching issue or open one before development. Verify the author is repository owner `woojubb`. Stop immediately on any other author. Group related findings from a session in one issue.
- Start from that issue and freshly fetched `origin/develop`. Before coding, research current behavior, prior decisions and primary sources. Record findings, outcome, acceptance, design and risks in one issue comment.
- Before implementing **every feature**, search package exports and app code for matching behavior and trace the callers. Always assess [refactoring the existing package](ARCHITECTURE.md#key-architectural-decisions), including splitting responsibilities, moving host dependencies behind ports or extracting shared code.
  Do not code until the issue comment records paths checked, affected callers, the refactoring assessment, decision and verification plan. Prefer reuse or extension. If a refactor or neutral extraction is needed, migrate all callers and delete the copies together. New implementation requires evidence that reuse and refactoring cannot meet the guarantees.
- Commit and push each meaningful step. Edit that comment in place with branch, PR, progress, remaining work and open decisions. Keep each PR scoped to one issue. Close verified work with PR and commit evidence and track any remainder in one new issue.
- Require green CI and [`pr-review-reviewer`](.claude/agents/pr-review-reviewer.md) approval of the completed PR diff. Post approval with the head SHA and `ACTIONABLE FINDINGS` line on the PR.
  Resolve MUST/SHOULD. Re-review only affected fixes unless new evidence warrants more. Wait for CI in a bounded foreground command (`gh pr checks <n> --watch`) and act on the result in the same turn. Then merge through the PR. Never push to `develop` or `main` directly.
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

For CLI runtime changes, run the affected [workspace SDK wire replay](packages/agent-cli/src/__tests__/cli-wire-replay.test.ts) or [pinned SDK launcher test](packages/agent-cli/src/__tests__/dev-launcher.test.ts) and cite its CI job in the PR. Use disposable HOME and PRODUCT_USER_STATE_DIR for every CLI check. Run heavy suites serially on a machine. Repeat a check only to investigate a failure. Check release and promotion prerequisites before a long run.

Tests must be deterministic across machines, platforms and runs. Control time, event ordering, randomness, network and state. When necessary, expose a seam to observe completion. Never mask failures with retries, longer waits or skips.

## Non-obvious facts

- The owner works on both macOS and Linux; shell commands must be portable or check `uname -s`.
- `.agents/skills/` in product code is a product feature (Robota loads a user project's skills), not this harness.
- This repository pins pnpm 10.34.9. Use the external `worktree-deps` workflow for scoped local installs and completed-worktree cleanup.

## Ask first

npm publish (unless the owner asked for the release), release tags, deleting remote branches other than
merged PR heads covered above, changing CI permissions or repository settings, anything touching secrets.

Include a recommendation and reasons when requesting owner action, including credentials, OTP or 2FA.

Harness changes must reduce lines and required work. Exceptions require a reproduced failure and the owner's decision.
