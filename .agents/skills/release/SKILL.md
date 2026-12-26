---
name: release
description: Generate one release PR from develop to main, publish its retained npm tarballs, and report delivery artifacts.
---

# Release

An owner release request authorizes versioning, merging, tagging, publication and approval of that release's
npm environment. Use one PR per release; do not create a separate version-bump PR or repeat review of unchanged source.

1. Fetch develop and main. Branch from current develop and include any version metadata already on main
   before running `pnpm run version`. Keep that integration on the release branch, not in an extra promotion PR.
   Generate versions with the repository command, never by hand. Open this branch's PR against main.
   An SDK change reaches the CLI as two releases with a pin move between them: once the SDK release is on npm,
   `node scripts/product/adopt-sdk-pins.mjs --apply` in its own PR into develop, then the CLI release. Until that
   move keep the product's exact npm aliases, also when Changesets warns about them. The version command applies
   every pending changeset, so for an SDK release move those of the CLI and of the private packages it bundles
   aside while it runs, and put them back; a changeset that names both sides is split on develop first. Raise a
   package to minor when the contract of an exported port changes, also when only its doc comment states the change.
   Reuse recorded source checks; run only checks needed by changed source. For a CLI release, the installed-CLI
   acceptance is `pnpm --filter ./packages/agent-cli run test:bin react-identity` on the built CLI, and the
   installed CLI's normal prompt and its `/cost` result, recorded with disposable HOME/product state.
2. Merge the release PR. A CLI version bump tags its exact main commit and starts native and desktop builds.
   For each changed public SDK package, create `sdk-<package directory>-<configured release prefix><package version>`
   at that same main commit. If only the app version changed, create
   `app-<configured release prefix><app version>` at that commit; a concurrent CLI release already packages
   that app version. SDK and app tags do not start the standalone
   CLI native release. App tags run from their push; recover an app release by rerunning failed jobs in
   that same run, not by dispatching a new one. Publish changed SDK dependencies before dependents.
3. Dispatch `publish.yml` on main for each changed SDK package (`component=sdk`, `package=<directory>`), or in a
   CLI release for the CLI (`component=cli`, empty `package`), with each exact tag. Confirm its head SHA, the peeled tag and main
   agree, then approve that run's waiting `npm-publish` deployment. Preparation builds, packs and checks once,
   preserving the exact tarball as an artifact. Publish uses npm trusted publishing with provenance.
4. After an understood partial failure, rerun only failed jobs in the same run. Successful preparation is
   reused; never repack an already published version or restart the entire workflow to resume publication.
   An existing version must have matching integrity.
   The publish job waits, within one 20-minute bound, for the registry to serve the published version and `latest`
   and for the install lock generation to resolve it; if that bound passes, resume the same retained artifact.
5. Successful CLI npm completion starts the agent image. The Feature runs when both native and CLI npm
   completion events have succeeded for the same commit. Confirm npm latest versions and durable receipts;
   for CLI releases also confirm native/desktop assets, Feature, multi-platform image delivery and the
   repository's Latest release. Producers create GitHub releases with `--latest=false`; the macOS verification
   workflow marks the tag Latest after both producers are verified and never moves Latest backward. If its
   `mark-latest` job fails or is skipped, run `gh release edit <tag> --latest` once the release is complete.
   For an app-only release, confirm its desktop installers and the app-only macOS verification job.

Keep tarball inspection, integrity, provenance, signing and real installed-artifact checks at the delivery
boundary. Do not repeat full package packing in PR CI or reconstruct past release diffs to authorize a release.
Use short timeouts based on observed work with a small margin. A missing prerequisite is a concrete failed or
pending state, never an unbounded runner wait.

Before tagging, check every prerequisite that could force a second pass: each package's trusted publisher
(`npm view <package> _npmUser` names GitHub Actions), the npm login when a first publication is needed, the version
plan read from `pnpm run version`, for each package whose changesets remove or rename an export its
`publish-packages.sh --dry-run` in a generated product workspace, and installed-CLI acceptance, both on the release
branch head. From the tags until the last publish, and for a CLI release until the `resolve` job of
`release-image.yml` has passed, main is frozen: no promotion or merge to main, because `publish.yml` requires the tag,
the workflow SHA and main to be one commit and that job requires the published commit to be main; tell every session
when the tags are pushed.

Never overwrite published versions or tags. First publication of a new npm package requires owner OTP/setup;
do not guess or retain credentials. Source changes made after a tag belong to a new release.
