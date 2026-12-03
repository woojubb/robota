#!/bin/sh
set -eu

case "${PERSONAL_AGENT_HOST_PROXY_BIND:-}" in
  '') ;;
  127.0.0.1) export XDG_CONFIG_HOME=/config/loopback ;;
  *) printf '%s\n' 'PERSONAL_AGENT_HOST_PROXY_BIND must be 127.0.0.1 or unset' >&2; exit 1 ;;
esac

# Resume only within the selected listener policy. With no saved configuration, start admin-only.
exec caddy run --config /etc/caddy/Caddyfile --adapter caddyfile --resume
