#!/usr/bin/env bash
# Restore and verify a complete offline release without replacing any conflicting tag.
set -euo pipefail
cd "$(dirname "$0")"
if command -v sha256sum >/dev/null; then
  sha256sum -c SHA256SUMS
else
  shasum -a 256 -c SHA256SUMS
fi
roles=(host runtime personal guard proxy)
index=0
while IFS=$'\t' read -r role ref image_id platform file; do
  if [[ $index -ge 5 || $role != "${roles[$index]}" || $platform != linux/amd64 || $file != "$role-linux-amd64.tar.gz" || ! $image_id =~ ^sha256:[a-f0-9]{64}$ ]]; then
    echo 'Invalid image inventory' >&2; exit 1
  fi
  # A pre-existing tag can be a multi-platform index. Compare its AMD64 image.
  if docker image inspect "$ref" >/dev/null 2>&1; then
    present=$(docker image inspect --platform "$platform" --format '{{.Id}}' "$ref")
    if [[ $present != "$image_id" ]]; then echo "Conflicting local image: $ref" >&2; exit 1; fi
  fi
  index=$((index + 1))
done < images.tsv
if [[ $index != 5 ]]; then echo 'Incomplete image inventory' >&2; exit 1; fi
while IFS=$'\t' read -r role ref image_id platform file; do
  # A single-platform load must not collapse an existing, compatible multi-platform tag.
  local_id=$(docker image inspect --format '{{.Id}}' "$ref" 2>/dev/null || true)
  if [[ -z $local_id || $local_id == "$image_id" ]]; then
    docker image load --platform "$platform" --input "$file"
  fi
  observed=$(docker image inspect --platform "$platform" --format '{{.Id}} {{.Os}}/{{.Architecture}}' "$ref")
  if [[ $observed != "$image_id $platform" ]]; then echo "Unexpected $role image after load" >&2; exit 1; fi
  printf 'verified %s %s %s\n' "$role" "$ref" "$observed"
done < images.tsv
