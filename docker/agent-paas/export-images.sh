#!/usr/bin/env bash
# Export the tested, tagged releases already present in the selected Docker daemon.
set -euo pipefail
if [[ $# != 6 ]]; then
  echo 'Usage: export-images.sh NEW_DIRECTORY HOST_TAG RUNTIME_TAG PERSONAL_TAG GUARD_TAG PROXY_TAG' >&2
  exit 2
fi
output=$1
shift
if [[ -e $output ]]; then echo 'Output directory already exists' >&2; exit 2; fi
mkdir -p "$(dirname "$output")"
staging=$(mktemp -d "${output}.tmp.XXXXXXXX")
trap 'rm -rf -- "$staging"' EXIT
roles=(host runtime personal guard proxy)
script_dir=$(cd "$(dirname "$0")" && pwd)
for file in README.md load-images.sh compose.paas.yaml compose.fresh.yaml compose.standalone.yaml init-project.mjs chat.mjs inspect-model-operations.mjs verify-model-operations.mjs verify-model-operations-relay.mjs creation-intent.mjs verify-creation.mjs verify-releases.mjs verify-personal-history.mjs fixture-model.mjs; do
  cp "$script_dir/$file" "$staging/"
done
for file in compose.yaml proxy.Caddyfile proxy-start.sh example.env; do
  cp "$script_dir/../personal-agent-host/$file" "$staging/"
done
for role in "${roles[@]}"; do
  ref=$1
  shift
  if [[ ! $ref =~ ^[a-zA-Z0-9][a-zA-Z0-9./_:-]*:[a-zA-Z0-9_][a-zA-Z0-9_.-]*$ || $ref == sha256:* ]]; then
    echo "Expected a tagged $role image" >&2; exit 2
  fi
  # Keep the same immutable ID the host used to provision the account. Filtering an OCI index
  # may discard attestations even if it has only one runnable platform, changing that ID.
  platform=$(docker image inspect --platform linux/amd64 --format '{{.Os}}/{{.Architecture}}' "$ref")
  if [[ $platform != linux/amd64 ]]; then echo "Missing AMD64 $role image" >&2; exit 1; fi
  image_id=$(docker image inspect --format '{{.Id}}' "$ref")
  file="$role-linux-amd64.tar.gz"
  docker image save "$ref" | gzip -1n > "$staging/$file"
  printf '%s\t%s\t%s\t%s\t%s\n' "$role" "$ref" "$image_id" linux/amd64 "$file" >> "$staging/images.tsv"
done
(
  cd "$staging"
  if command -v sha256sum >/dev/null; then
    sha256sum * > SHA256SUMS
  else
    shasum -a 256 * > SHA256SUMS
  fi
)
mv -- "$staging" "$output"
trap - EXIT
