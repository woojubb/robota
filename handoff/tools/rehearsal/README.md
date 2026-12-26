# Rehearsing a pin move before anything is published

Runs the state a release leads to, without publishing: the SDK packed at the versions the release
generates, the pins of the product modules moved to them, and the product's own part of the change.

1. `git archive <head> | tar -x -C <copy>`; `git init`, commit (tools need a repository).
2. `worktree-deps install --at <copy> --package ...` for every `@robota-sdk/*` workspace package.
3. `pnpm run version` in the copy (the release's version plan).
4. Build and `pnpm pack --pack-destination <tarballs>` each bumped package.
5. `node cutover-registry.mjs <tarballs> <port file>` in the background, then append
   `@robota-sdk:registry=http://127.0.0.1:<port>/` to the copy's `.npmrc`. The stand-in answers as the
   public registry does and adds each packed tarball as the newest version of its package.
   (pnpm overrides to `file:` tarballs do NOT work: dependencies of published siblings still go to the
   public registry and fail on the unpublished version.)
6. `node scripts/product/adopt-sdk-pins.mjs --apply` (moves pins, regenerates the lockfile, refuses a
   split resolution), then install again.
7. Apply the product's part, build `@robota-sdk/agent-cli^...`, then typecheck, eslint, build and
   `vitest run` in `packages/agent-cli` (about 4 minutes locally), which includes the wire replay.
8. `RELEASE_COMPONENT=sdk PRODUCT_PACKAGE_SCOPE=@robota-sdk PROJECT_NPM_REGISTRY_URL=https://registry.npmjs.org node scripts/publish/verify-tarballs.mjs <tarballs>`
   runs publint, attw and the release-consistency rule. `check-publish-safety.mjs` only passes in a
   generated product workspace (the source manifests carry no repository URL).

`cutover-rehearsal.yml` is the same on a hosted Linux runner, as a temporary workflow on the pull
request branch.

## What changed by 2026-12-26 (the release with exact siblings and one publishing run)

The steps above were written for an earlier release. What holds now, as rehearsed on 2026-12-26
(`side-session-notes/robota-tests-follow-events/remainder-results/rehearsal.md` has the run with its numbers):

- Step 3: move every changeset that names a package outside the SDK component aside first (the command line, the
  private packages, the apps), as the release skill says, then `pnpm run version`.
- Steps 4 and 8: `pnpm release:check --pack-dir <empty dir>` in a generated product workspace packs all members,
  keeps the tarballs whose version npm lacks and checks them; no packing by hand, no direct call of the verifier.
  The stand-in registry needs exactly those kept tarballs (it refuses a version npm already has).
  Generating the workspace: `pnpm exec tsx scripts/product/generate-workspace.mjs --env <product.env> --out <dir>
  --github-env <file>`; the file it writes is KEY=value with unquoted JSON, so load it with a small Node script, not
  with `source`.
- Step 5: `node cutover-registry.mjs <tarballs> <port file> [port]`. The port ends up in the copy's lockfile, so a
  restart must pass the same port.
- Step 7: the examples need their own build of what they import (`pnpm --filter 'robota-capability-agent-eval^...'
  run build`) before `examples:typecheck`.
- `worktree-deps install --at <copy> ...` accepts a directory that is no git worktree.
- Lint a package from the repository root (the root `lint` script); inside a built package `eslint .` also visits
  `dist/`.
- The lockfile of the copy names the stand-in registry and must never reach a real pull request.
