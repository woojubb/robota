# syntax=docker/dockerfile:1
# Build with docker/agent-browser as the context. No provider, platform or account credentials belong here.
FROM node:22-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb AS packages
WORKDIR /build
# Verify the npm tarball against the SHA-512 in pnpm-lock.yaml. playwright-core has no dependencies.
RUN npm pack --ignore-scripts --silent playwright-core@1.61.1 \
 && echo '87b425b7a9b8444a76e6abc876f6c3b55983e0ba955dfa51c61391bfd2f48f3113334e69e1fb8f27774acae4974310d26d79e64bbf470208bde7cf65192a4b92  playwright-core-1.61.1.tgz' | sha512sum -c - \
 && npm install --offline --ignore-scripts --no-audit --no-fund --no-save --package-lock=false ./playwright-core-1.61.1.tgz

FROM node:22-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb
RUN apt-get update \
 && apt-get install -y --no-install-recommends chromium dumb-init fonts-noto-cjk \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /opt/agent-browser
COPY --from=packages --chown=root:root /build/node_modules ./node_modules
COPY --chown=root:root --chmod=0444 *.mjs ./
ENV NODE_OPTIONS=--disable-sigusr1 CHROMIUM_PATH=/usr/bin/chromium
USER node
EXPOSE 8080
ENTRYPOINT ["/usr/bin/dumb-init", "--", "node", "server.mjs"]
