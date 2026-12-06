# syntax=docker/dockerfile:1
FROM node:22-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb AS build
WORKDIR /src
COPY . .
RUN npm install --global --no-audit --no-fund "$(node -p 'require("./package.json").packageManager')" \
 && pnpm install --frozen-lockfile --filter robota-agent-server... \
 && pnpm --filter robota-agent-server build

FROM node:22-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb
ENV ROBOTA_SERVER_BIND=0.0.0.0 NODE_OPTIONS=--disable-sigusr1
RUN install -d -m 0755 /opt/agent-server && install -d -m 0700 -o node -g node /var/lib/agent-server
COPY --from=build --chown=root:root --chmod=0444 /src/apps/agent-server/dist/server.cjs /opt/agent-server/server.cjs
USER node
RUN node --check /opt/agent-server/server.cjs
WORKDIR /home/node
EXPOSE 8080
ENTRYPOINT ["node", "--disable-sigusr1", "/opt/agent-server/server.cjs"]
