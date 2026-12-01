#!/usr/bin/env bash
set -euo pipefail
: "${CREDENTIAL_ENV_FILE:?set CREDENTIAL_ENV_FILE to a file holding an AI_GATEWAY_API_KEY= line}"
AI_GATEWAY_API_KEY="$(grep -m1 '^AI_GATEWAY_API_KEY=' "$CREDENTIAL_ENV_FILE" | cut -d= -f2- | tr -d "\"' \r")"
[ -n "$AI_GATEWAY_API_KEY" ] || { echo "no gateway key line" >&2; exit 2; }
export AI_GATEWAY_API_KEY
exec node "$(dirname "$0")/cache-probe.mjs"
