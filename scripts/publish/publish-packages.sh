#!/usr/bin/env bash
#
# publish-packages.sh — the one path of a release: RELEASE_COMPONENT `sdk` (default) is every public SDK package,
# each at its own version; `cli` is the command line.
#
# Usage, in a generated product workspace:
#   pnpm release:check                              # install, build, pack and check; publishes nothing
#   publish-packages.sh --pack-dir <dir>            # the same, keeping the tarballs to upload in an empty <dir>
#   publish-packages.sh --trusted --pack-dir <dir>  # upload exactly those tarballs (for publish.yml)
#
# `--trusted` is meant for publish.yml, where npm uses the workflow's OIDC identity and the approval environment
# guards the job. Nothing here checks that: elsewhere npm would publish with whatever login it finds. A retry skips
# versions already on the registry with the same bytes. Packages are published under `latest` only: trusted
# publishing cannot move dist-tags.
#
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT_DIR"

PACKAGE_SCOPE="${PRODUCT_PACKAGE_SCOPE:?Set PRODUCT_PACKAGE_SCOPE from the selected product configuration.}"
PROJECT_REPOSITORY_URL="${PROJECT_REPOSITORY_URL:?Set PROJECT_REPOSITORY_URL from the selected product configuration.}"
REGISTRY="${PROJECT_NPM_REGISTRY_URL:?Set PROJECT_NPM_REGISTRY_URL from the selected product configuration.}"
if [[ ! "$PACKAGE_SCOPE" =~ ^@[a-z0-9][a-z0-9._-]*$ ]]; then
  echo "❌ Invalid PRODUCT_PACKAGE_SCOPE." >&2
  exit 1
fi
if [[ "$REGISTRY" != https://* ]]; then
  echo "❌ PROJECT_NPM_REGISTRY_URL must use HTTPS." >&2
  exit 1
fi
if [ -n "${PROJECT_PACKAGE_ACCESS:-}" ]; then
  case "$PROJECT_PACKAGE_ACCESS" in public|restricted) export npm_config_access="$PROJECT_PACKAGE_ACCESS" ;; *)
    echo "❌ PROJECT_PACKAGE_ACCESS must be public or restricted." >&2
    exit 1
    ;;
  esac
fi
TRUSTED="false"
PACK_DIR=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --trusted) TRUSTED="true" ;;
    --pack-dir) PACK_DIR="${2:?--pack-dir requires a directory}"; shift ;;
    *)
      echo "❌ Unknown argument: $1 (known: --pack-dir <dir>, --trusted)" >&2
      exit 1
      ;;
  esac
  shift
done
export RELEASE_COMPONENT="${RELEASE_COMPONENT:-sdk}"

# A retained artifact is already built, packed and checked. Never recreate it on retry.
if [ "$TRUSTED" = "true" ]; then
  export npm_config_registry="$REGISTRY" npm_config_fetch_timeout=15000 npm_config_fetch_retries=0
  node scripts/publish/publish-tarballs.mjs "${PACK_DIR:?--trusted requires --pack-dir}"
  echo "🔐 Binding registry tarballs to the reviewed release source..."
  node scripts/publish/generate-integrity-manifest.mjs "$PACK_DIR" \
    "${RELEASE_INTEGRITY_MANIFEST:?Set RELEASE_INTEGRITY_MANIFEST to the receipt path.}"
  echo "🎉 Published the $RELEASE_COMPONENT release"
  exit 0
fi

DIRECTORIES=$(node --input-type=module -e '
  import { releasePackages } from "./scripts/harness/workspace-packages.mjs";
  const packages = releasePackages(".", process.argv[1]);
  if (!packages.length) throw new Error("The workspace has no public package of this component.");
  for (const { dir } of packages) console.log(dir);
' "$RELEASE_COMPONENT")
FILTERS=()
while IFS= read -r DIRECTORY; do FILTERS+=(--filter "{$DIRECTORY}..."); done <<< "$DIRECTORIES"
PACK_DIR="${PACK_DIR:-$(mktemp -d "${TMPDIR:-/tmp}/package-upload.XXXXXX")}"
mkdir -p "$PACK_DIR"
PACK_DIR="$(cd "$PACK_DIR" && pwd)"
PACKED="$(mktemp -d "${TMPDIR:-/tmp}/package-pack.XXXXXX")"
trap 'rm -rf "$PACKED"' EXIT
pnpm install --frozen-lockfile --filter robota-monorepo "${FILTERS[@]}"
pnpm -r "${FILTERS[@]}" run build
node scripts/harness/check-publish-safety.mjs
while IFS= read -r DIRECTORY; do
  (cd "$DIRECTORY" && pnpm pack --pack-destination "$PACKED" >/dev/null)
done <<< "$DIRECTORIES"
node scripts/publish/verify-tarballs.mjs "$PACKED" "$PACK_DIR"
echo "The tarballs to upload are in $PACK_DIR; nothing was published."
