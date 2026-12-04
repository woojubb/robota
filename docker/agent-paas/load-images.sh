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
  # Preserve any existing tag, including its complete OCI index.
  if docker image inspect "$ref" >/dev/null 2>&1; then
    present=$(docker image inspect --format '{{.Id}}' "$ref")
    if [[ $present != "$image_id" ]]; then echo "Conflicting local image: $ref" >&2; exit 1; fi
  fi
  index=$((index + 1))
done < images.tsv
if [[ $index != 5 ]]; then echo 'Incomplete image inventory' >&2; exit 1; fi
while IFS=$'\t' read -r role ref image_id platform file; do
  # Loading a single architecture could collapse an existing multi-platform tag.
  if ! docker image inspect "$ref" >/dev/null 2>&1; then
    docker image load --input "$file"
  fi
  actual_id=$(docker image inspect --format '{{.Id}}' "$ref")
  actual_platform=$(docker image inspect --platform "$platform" --format '{{.Os}}/{{.Architecture}}' "$ref")
  observed="$actual_id $actual_platform"
  if [[ $observed != "$image_id $platform" ]]; then echo "Unexpected $role image after load" >&2; exit 1; fi
  printf 'verified %s %s %s\n' "$role" "$ref" "$observed"
done < images.tsv
