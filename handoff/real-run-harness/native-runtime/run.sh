#!/usr/bin/env bash
# Authenticated-acceptance harness for the private native-runtime CLI entry; see run.mjs for the
# scenarios and the environment it reads (MODE, ROBOTA_REPO, NATIVE_ROOT, NATIVE_RUNTIME_TOKEN).
# The token is read from the environment only; this script never prints or stores it.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
: "${MODE:?set MODE=real or MODE=simulated}"
: "${ROBOTA_REPO:?set ROBOTA_REPO to the checkout}"
: "${NATIVE_ROOT:?set NATIVE_ROOT to the native runtime install root}"
if [ "$MODE" = real ] && [ -z "${NATIVE_RUNTIME_TOKEN:-}" ]; then
  echo "run.sh: MODE=real needs NATIVE_RUNTIME_TOKEN in the environment" >&2
  exit 2
fi
if [ "$(uname -s)" != Darwin ]; then
  echo "run.sh: the native runtime sandbox exists only on macOS" >&2
  exit 2
fi
# The repository's pinned Node (volta resolves it from the checkout's package.json).
node_bin="$(cd "$ROBOTA_REPO" && node -p 'process.execPath')"
exec "$node_bin" "$here/run.mjs"
