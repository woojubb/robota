#!/usr/bin/env bash
# Launch the daily-use scenarios: reads the owner's token file into the environment of
# tui-scenarios.mjs only. The value is never printed, logged or written anywhere else.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
token_file="${NATIVE_TOKEN_FILE:-$HOME/.config/robota-native/token}"
if [ ! -s "$token_file" ]; then
  echo "scenarios-real.sh: the token file is missing or empty" >&2
  exit 2
fi
: "${ROBOTA_REPO:?set ROBOTA_REPO to the checkout}"
: "${NATIVE_ROOT:?set NATIVE_ROOT to the native runtime install root}"
NATIVE_RUNTIME_TOKEN="$(<"$token_file")"
export NATIVE_RUNTIME_TOKEN
node_bin="$(cd "$ROBOTA_REPO" && node -p 'process.execPath')"
exec "$node_bin" "$here/tui-scenarios.mjs"
