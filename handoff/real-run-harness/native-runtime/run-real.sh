#!/usr/bin/env bash
# Launch the authenticated run: reads the owner's token file into the environment of run.sh only.
# The value is never printed, logged or written anywhere else.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
token_file="${NATIVE_TOKEN_FILE:-$HOME/.config/robota-native/token}"
if [ ! -s "$token_file" ]; then
  echo "run-real.sh: the token file is missing or empty" >&2
  exit 2
fi
NATIVE_RUNTIME_TOKEN="$(<"$token_file")"
export NATIVE_RUNTIME_TOKEN
export MODE=real
exec "$here/run.sh"
