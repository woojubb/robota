# syntax=docker/dockerfile:1
FROM node:22-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb AS build
WORKDIR /src
COPY . .
RUN npm install --global --no-audit --no-fund "$(node -p 'require("./package.json").packageManager')" \
 && pnpm install --frozen-lockfile --filter robota-agent-runtime... \
 && pnpm --filter robota-agent-runtime build

FROM node:22-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb
ARG ROBOTA_MODEL_OPERATIONS=off
ENV ROBOTA_MODEL_OPERATIONS=${ROBOTA_MODEL_OPERATIONS}

ENV ROBOTA_AGENT_BIND=0.0.0.0 NODE_OPTIONS=--disable-sigusr1
RUN install -d -m 0755 /opt/agent-runtime \
 && install -d -m 0700 -o node -g node /var/lib/robota-agent
COPY --from=build --chown=root:root --chmod=0444 /src/apps/agent-runtime/dist/server.cjs /opt/agent-runtime/server.cjs
USER node
RUN node --check /opt/agent-runtime/server.cjs
WORKDIR /home/node
VOLUME ["/var/lib/robota-agent"]
EXPOSE 7360
ENTRYPOINT ["node","--disable-sigusr1","/opt/agent-runtime/server.cjs"]
