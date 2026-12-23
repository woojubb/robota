# syntax=docker/dockerfile:1
#
# The personal agent, built from this repository's sources. See README.md in this directory.
#
#   docker build -f docker/personal-agent/Dockerfile -t personal-agent:local .
#
# The build context is the repository root. A build behind a proxy that re-signs TLS can hand its
# CA certificate in as a build secret (`--secret id=extra-ca,src=<file>`); it is used for the install
# step only and never becomes part of the image.

FROM node:22-bookworm-slim AS build
WORKDIR /src
COPY . .
RUN --mount=type=secret,id=extra-ca,required=false \
  set -eu; \
  if [ -f /run/secrets/extra-ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/extra-ca; fi; \
  npm install --global --no-audit --no-fund "$(node -p 'require("./package.json").packageManager')"; \
  pnpm install --frozen-lockfile --filter "robota-personal-agent..."; \
  pnpm --filter "robota-personal-agent..." build; \
  pnpm --filter robota-personal-agent deploy --prod --legacy /out

FROM node:22-bookworm-slim
ARG ROBOTA_MODEL_OPERATIONS=off
ENV ROBOTA_MODEL_OPERATIONS=${ROBOTA_MODEL_OPERATIONS}


# Chromium for the agent's own browser comes from the distribution. dumb-init runs the agent: it reaps
# the browser's children and forwards stop signals. The host's one-off commands run under tini, which
# cannot run the agent: it installs no signal handler, and a VM runtime kills a first process without
# one instead of asking it to stop.
RUN apt-get update \
  && apt-get install -y --no-install-recommends chromium dumb-init tini ca-certificates fonts-noto-cjk \
  && rm -rf /var/lib/apt/lists/*

# Those packages give every build a random machine id, by which the agent recognises what its own
# earlier start left open. With another id, a rebuilt image takes its account's saved conversations for
# ones another machine is writing and does not open them, so the id is fixed and must never change: it is
# the one the images already in use carry. The host name tells accounts apart.
RUN printf '%s\n' fabbc515660c46bfb634512712dabb68 | tee /var/lib/dbus/machine-id > /etc/machine-id

# The agent and the ingress forwarder run from a copy of Node that their user can execute but not read.
# The kernel starts a program it may not read as non-dumpable, so another process of the same user (the
# browser, a page it renders) can neither read the agent's memory or environment nor attach to it with
# ptrace or take its descriptors with pidfd_getfd. The ordinary Node stays for the health check, the
# host's one-off commands and what the agent runs on the person's behalf.
RUN install -m 0111 -o root -g root /usr/local/bin/node /opt/personal-agent-node

# Installed root-owned, so the agent (running as `node`) cannot modify its own program.
COPY --from=build --chown=root:root /out /opt/personal-agent
RUN chmod -R a-w /opt/personal-agent \
  && ln -s /opt/personal-agent/bin/personal-agent.mjs /usr/local/bin/personal-agent

# The root filesystem is read-only, so nothing under $HOME is writable. Chromium keeps its crash-report
# database under $XDG_CONFIG_HOME and font cache under $XDG_CACHE_HOME; with those unwritable its crash
# handler starts without a database and the browser aborts at launch. They live in the state volume.
ENV NODE_OPTIONS=--disable-sigusr1 \
    HOME=/home/node \
    PERSONAL_AGENT_STATE_DIR=/home/node/.personal \
    PERSONAL_AGENT_CHROMIUM=/usr/bin/chromium \
    XDG_CONFIG_HOME=/home/node/.personal/xdg/config \
    XDG_CACHE_HOME=/home/node/.personal/xdg/cache

# The forwarder for managed and bridge-network units (see the entrypoint).
COPY --chown=root:root --chmod=0444 docker/personal-agent/ingress-forwarder.mjs /opt/personal-agent-ingress.mjs

RUN mkdir -p /home/node/.personal && chown node:node /home/node/.personal && chmod 0700 /home/node/.personal

# Configures the provider from the environment on every start (the key itself is only ever read
# from the variable PERSONAL_AGENT_API_KEY_ENV names), then runs the agent in the foreground,
# published through the host's reverse proxy when PERSONAL_AGENT_PUBLIC_URL is set. Every start of the
# agent and of the forwarder names the execute-only Node: the program's own `#!/usr/bin/env node` line
# would find the ordinary one.
COPY --chmod=0755 <<'EOF' /usr/local/bin/personal-agent-entrypoint
#!/bin/sh
set -eu
# Preserve host-supplied Node settings while preventing SIGUSR1 from enabling the inspector.
NODE_OPTIONS="${NODE_OPTIONS:+$NODE_OPTIONS }--disable-sigusr1"
export NODE_OPTIONS
agent_node=/opt/personal-agent-node
agent_program=/opt/personal-agent/bin/personal-agent.mjs
bridge_ingress="${PERSONAL_AGENT_BRIDGE_INGRESS-false}"
case "$bridge_ingress" in
  true)
    if [ -z "${PERSONAL_AGENT_PUBLIC_URL:-}" ] || [ -n "${PERSONAL_AGENT_INGRESS_ADDR:-}" ]; then
      echo 'PERSONAL_AGENT_BRIDGE_INGRESS=true requires PERSONAL_AGENT_PUBLIC_URL and cannot be combined with PERSONAL_AGENT_INGRESS_ADDR' >&2
      exit 2
    fi
    # The bridge forwards the container's own port 7362, which a managed unit's maintenance channel uses.
    if [ -n "${PERSONAL_AGENT_MAINTENANCE_KEY+x}" ]; then
      echo 'PERSONAL_AGENT_BRIDGE_INGRESS=true cannot be combined with PERSONAL_AGENT_MAINTENANCE_KEY' >&2
      exit 2
    fi
    ;;
  false) ;;
  *)
    echo 'PERSONAL_AGENT_BRIDGE_INGRESS must be true or false' >&2
    exit 2
    ;;
esac
# The bridge has dynamically assigned addresses. Forward two separate ingress ports and keep
# their listeners and the agent under one process so a bind failure stops the container.
if [ "$bridge_ingress" = true ]; then exec "$agent_node" /opt/personal-agent-ingress.mjs --bridge; fi
# A host that runs this unit on a network of its own sets PERSONAL_AGENT_INGRESS_ADDR to the unit's
# address; the forwarder then relays that address's ports to the agent's loopback ones.
if [ -n "${PERSONAL_AGENT_INGRESS_ADDR:-}" ]; then "$agent_node" /opt/personal-agent-ingress.mjs & fi
# Published through a TLS reverse proxy on the host when a public URL is given.
if [ -n "${PERSONAL_AGENT_PUBLIC_URL:-}" ]; then exec "$agent_node" "$agent_program" start --server; fi
exec "$agent_node" "$agent_program" start
EOF

USER node
WORKDIR /home/node
VOLUME ["/home/node/.personal"]
ENTRYPOINT ["dumb-init", "--single-child", "--", "personal-agent-entrypoint"]
