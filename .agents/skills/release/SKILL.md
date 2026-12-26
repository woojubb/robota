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
   `node scripts/product/adopt-sdk-pins.mjs --apply` in its own PR into develop, then the CLI release. The script
   does not touch the `@robota-sdk/workflows` artifact the CLI bundles: qualify one against exactly the SDK versions
   being pinned (`vendor/robota-workflows/README.md`), and when the pinned one fails, move it in that PR. Until that
   move keep the product's exact npm aliases, also when Changesets warns about them. The version command applies
   every pending changeset, so for an SDK release move every changeset that names a package outside the SDK component
   aside while it runs, and put them back; one that names both sides is split on develop first. The component is
   what `releasePackages(root, 'sdk')` in `scripts/harness/workspace-packages.mjs` returns: the CLI, every private
   package and the apps are outside it. Check each package's level against the rule in `CONTRIBUTING.md` ("Changesets")
   before that command runs, because a published version cannot be corrected.
   Reuse recorded source checks; run only checks needed by changed source. For a CLI release, the installed-CLI
   acceptance is `pnpm --filter ./packages/agent-cli run test:bin react-identity` on the built CLI, and the
   installed CLI's normal prompt and its `/cost` result, recorded with disposable HOME/product state.
2. Merge the release PR. A CLI version bump tags its exact main commit and starts native and desktop builds.
   For an SDK release, create one tag at that same main commit, named `sdk-` and the first 12 hex digits of that
   commit (`sdk-$(git rev-parse origin/main | cut -c1-12)`): each SDK package has its own version, so the tag names
   the commit and the release notes list the versions. If only the app version changed, create
   `app-<configured release prefix><app version>` at that commit; a concurrent CLI release already packages
   that app version. SDK and app tags do not start the standalone
   CLI native release. App tags run from their push; recover an app release by rerunning failed jobs in
   that same run, not by dispatching a new one.
3. Dispatch `publish.yml` on main once with that exact tag: `component=sdk` for the SDK packages, `component=cli`
   for the CLI. Confirm its head SHA, the peeled tag and main agree. Preparation builds and packs every package of the
   component once and checks that each names its siblings at exactly their versions. Of the SDK it retains the
   tarballs whose version npm does not have, loads them together with npm's own tarballs of the siblings they name,
   and lists them: compare that list with the version plan, then approve that run's waiting `npm-publish` deployment.
   Publish uses npm trusted publishing with provenance and uploads a package after what it depends on. When npm has
   every SDK version the run ends green after preparation and asks for no approval.
4. After an understood partial failure, rerun only failed jobs in the same run while main is still the tagged
   commit. Successful preparation is reused; never repack an already published version or restart the entire workflow
   to resume publication. The rerun uploads what is still missing and refuses a version that npm has with other bytes
   than the retained tarball.
   The publish job waits, within one 20-minute bound, for the registry to serve the published versions and `latest`
   and for the install lock generation to resolve them; if that bound passes, resume the same retained artifact.
   What a stopped run uploaded names only versions that are already on npm, so it needs no repair. For an SDK release
   whose main has moved, tag the new main commit and dispatch again: that run uploads the versions npm still lacks,
   and its receipt covers only those. Give a version that cannot be completed the next number in a new release.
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
`publish.yml`, the version plan read from `pnpm run version`, and on the release branch head the release check below
for an SDK release or installed-CLI acceptance for a CLI release. `npm view <package> _npmUser` names who uploaded
the latest version: GitHub Actions means the package trusts the workflow, a person leaves it open. Then the owner,
signed in to npm, runs `bash scripts/publish/configure-trusted-publishers.sh <package>` with the variables the
release check takes: it registers the workflow, or fails and names the command that shows what is registered.

The release check needs the root dependencies installed and publishes nothing; `$DIR/tarballs` then holds the
tarballs that would be uploaded:

```bash
DIR=$(mktemp -d)
gh variable get PRODUCT_BUILD_ENV > "$DIR/product.env" # the configuration publish.yml uses
pnpm exec tsx scripts/product/generate-workspace.mjs --env "$DIR/product.env" --out "$DIR/workspace" --github-env "$DIR/workflow.env"
cd "$DIR/workspace"
# A shell cannot source workflow.env: its values are not quoted. These are the ones the check reads.
env $(grep -E '^(PRODUCT_PACKAGE_SCOPE|PROJECT_(REPOSITORY_URL|NPM_REGISTRY_URL|PACKAGE_ACCESS))=' "$DIR/workflow.env") \
  pnpm release:check --pack-dir "$DIR/tarballs"
```

From the tag until the publish run ends, and for a CLI release until the `resolve` job of `release-image.yml` has
passed, main is frozen: no promotion or merge to main, because `publish.yml` requires the tag, the workflow SHA and
main to be one commit and that job requires the published commit to be main; tell every session when the tags are
pushed.

Never overwrite published versions or tags. A package new to npm needs the owner's placeholder and trusted
publisher (`content/development/README.md`, "Publishing") before the first release that contains it; do not guess or retain credentials. Source changes made after a tag belong to a new release.
