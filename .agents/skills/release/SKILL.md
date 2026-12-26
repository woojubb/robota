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
   For an SDK release, create the one tag `sdk-<configured release prefix><SDK version>` at that same main commit;
   the SDK packages are one set with one version. If only the app version changed, create
   `app-<configured release prefix><app version>` at that commit; a concurrent CLI release already packages
   that app version. SDK and app tags do not start the standalone
   CLI native release. App tags run from their push; recover an app release by rerunning failed jobs in
   that same run, not by dispatching a new one.
3. Dispatch `publish.yml` on main once with that exact tag: `component=sdk` for the whole SDK set, `component=cli`
   for the CLI. Confirm its head SHA, the peeled tag and main agree, then approve that run's waiting `npm-publish`
   deployment once preparation is green. Preparation builds, packs and checks once, preserving the exact tarballs as
   an artifact. Publish uses npm trusted publishing with provenance and uploads a package after what it depends on.
4. After an understood partial failure, rerun only failed jobs in the same run while main is still the tagged
   commit. Successful preparation is reused; never repack an already published version or restart the entire workflow
   to resume publication. An existing version must have matching integrity.
   The publish job waits, within one 20-minute bound, for the registry to serve the published versions and `latest`
   and for the install lock generation to resolve them; if that bound passes, resume the same retained artifact.
   When main has moved or a version cannot be completed, abandon that number and release the next one: it contains
   the whole set, so nothing needs repair.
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

Before tagging, check every prerequisite that could force a second pass: that every package is on npm and trusts
`publish.yml` (`npm view <package> _npmUser` names GitHub Actions), the version plan read from `pnpm run version`,
and on the release branch head `pnpm release:check` in a generated product workspace for an SDK release or
installed-CLI acceptance for a CLI release. From the tag until the publish run ends, and for a CLI release until
the `resolve` job of `release-image.yml` has passed, main is frozen: no promotion or merge to main, because `publish.yml` requires the tag,
the workflow SHA and main to be one commit and that job requires the published commit to be main; tell every session
when the tags are pushed.

Never overwrite published versions or tags. A package new to npm needs the owner's placeholder and trusted
publisher (`content/development/README.md`, "Publishing") before the first release that contains it; do not guess or retain credentials. Source changes made after a tag belong to a new release.
