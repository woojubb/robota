#!/usr/bin/env bash
# Real cost check for the Claude price table: reads only the gateway key line of the owner's
# credential file (CREDENTIAL_ENV_FILE) into this process's environment; the value is never printed or written.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
: "${ROBOTA_REPO:?set ROBOTA_REPO to the checkout}"
: "${CREDENTIAL_ENV_FILE:?set CREDENTIAL_ENV_FILE to a file holding an AI_GATEWAY_API_KEY= line}"
AI_GATEWAY_API_KEY="$(grep -m1 '^AI_GATEWAY_API_KEY=' "$CREDENTIAL_ENV_FILE" | cut -d= -f2- | tr -d "\"' \r")"
[ -n "$AI_GATEWAY_API_KEY" ] || { echo "run.sh: no gateway key line" >&2; exit 2; }
export AI_GATEWAY_API_KEY
node_bin="$(cd "$ROBOTA_REPO" && node -p 'process.execPath')"
exec "$node_bin" "$here/tui-cost.mjs"
