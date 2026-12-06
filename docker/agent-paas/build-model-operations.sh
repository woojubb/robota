#!/usr/bin/env bash
# Build the two relay-v1 variants from a committed tree on the selected development Docker engine.
set -euo pipefail
if [[ $# != 1 || ! $1 =~ ^[a-f0-9]{40}$ ]]; then
  echo 'Usage: build-model-operations.sh FULL_SOURCE_COMMIT' >&2
  exit 2
fi
source_id=$1
short_id=${source_id:0:9}
base_source=2e6bd0413df89ee52af8d468ab9801fea933ddcb
base_tag=robota-paas-personal:2e6bd041-linux-amd64
base_id=sha256:47440e70518ab8002dc5bb9d0737003043cd9c7179a12113bf5169787bf264cd
repo=$(git rev-parse --show-toplevel)
test "$(git -C "$repo" rev-parse "$source_id^{commit}")" = "$source_id"
if [[ "$(docker image inspect --format '{{.Id}}' "$base_tag")" != "$base_id" ]]; then
  echo 'Load the verified baseline Personal image from the previous PaaS handoff.' >&2
  exit 1
fi
tags=("robota-agent-runtime:$short_id-relay-linux-amd64" "robota-personal-agent:$short_id-relay-linux-amd64")
for tag in "${tags[@]}"; do
  if docker image inspect "$tag" >/dev/null 2>&1; then
    echo "An image already exists under the release tag $tag." >&2; exit 1
  fi
done
staging=$(mktemp -d)
trap 'rm -r -- "$staging"' EXIT
mkdir -p "$staging/tree" "$staging/patch/src"
git -C "$repo" archive "$source_id" | tar -xf - -C "$staging/tree"
# A different dependency or launcher layout requires reviewing the base instead of layering an
# incomplete update over its compiled, platform-specific dependencies.
inherited=(apps/personal-agent/bin apps/personal-agent/package.json
           packages/agent-{core,framework,interface,local-host,mcp,product,session,tools,transport}
           packages/personal-gui-web)
if ! git -C "$repo" diff --quiet "$base_source" "$source_id" -- "${inherited[@]}"; then
  echo 'The inherited Personal runtime changed; rebuild and verify its baseline before using this overlay.' >&2
  exit 1
fi
# Deploy just the Personal runtime sources changed since the verified base. It can contain
# prebuilt GUI assets and platform-dependent packages which are intentionally carried forward.
git -C "$repo" diff --no-renames --name-status "$base_source" "$source_id" -- apps/personal-agent/src > "$staging/personal-files"
while IFS=$'\t' read -r status path; do
  if [[ -z $path || $path == */__tests__/* || $path == *.test.ts ]]; then continue; fi
  if [[ $status != A && $status != M ]]; then
    echo "Review Personal deployment removal or rename: $path" >&2; exit 1
  fi
  dest="$staging/patch/${path#apps/personal-agent/}"
  mkdir -p "$(dirname "$dest")"
  cp "$staging/tree/$path" "$dest"
done < "$staging/personal-files"
# Apply the current entrypoint, including the existing NODE_OPTIONS safety option, from the
# official source Dockerfile. Keep the old Chromium, GUI and package installation intact.
awk '/^COPY / && index($0,"personal-agent-entrypoint") && index($0,"<<") { body=1;next }
     body && $0=="EOF" {exit}
     body {print}' "$staging/tree/docker/personal-agent/Dockerfile" > "$staging/patch/personal-agent-entrypoint"
if [[ "$(head -n1 "$staging/patch/personal-agent-entrypoint")" != '#!/bin/sh' ]]; then
  echo 'The official Personal entrypoint was not found.' >&2; exit 1
fi
# The entrypoint and the ingress forwarder go together: the forwarder of the same source starts the
# agent from the Node it runs from, which the entrypoint (and the overlay) name.
cp "$staging/tree/docker/personal-agent/ingress-forwarder.mjs" "$staging/patch/personal-agent-ingress.mjs"
epoch=$(git -C "$repo" show -s --format=%ct "$source_id")
common=(--load --platform linux/amd64 --provenance=false --build-arg "SOURCE_DATE_EPOCH=$epoch" --label "org.opencontainers.image.revision=$source_id")
docker buildx build "${common[@]}" --build-arg ROBOTA_MODEL_OPERATIONS=relay-v1 \
  -t "${tags[0]}" -f "$staging/tree/docker/agent-runtime/Dockerfile" "$staging/tree"
docker buildx build "${common[@]}" --build-context "personal-patch=$staging/patch" \
  -t "${tags[1]}" -f "$staging/tree/docker/agent-paas/Dockerfile.personal-model-operations" "$staging/tree"
for tag in "${tags[@]}"; do
  docker image inspect --platform linux/amd64 --format '{{.Os}}/{{.Architecture}} {{.Id}}' "$tag"
done
