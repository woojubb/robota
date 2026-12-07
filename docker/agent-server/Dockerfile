# syntax=docker/dockerfile:1
# The hosted server's executor image. Its last stage holds only the executor bundle, with fixed
# timestamps (and SOURCE_DATE_EPOCH as a build argument), so a change that leaves the executor
# unchanged builds the same image and the deploy replaces no running container.
FROM node:22-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb AS build
WORKDIR /src
COPY . .
RUN npm install --global --no-audit --no-fund "$(node -p 'require("./package.json").packageManager')" \
 && pnpm install --frozen-lockfile --filter robota-agent-server... \
 && pnpm --filter robota-agent-server build \
 && node --check apps/agent-server/dist/executor.cjs \
 && install -d -m 0755 /out/opt/agent-server \
 && install -m 0444 apps/agent-server/dist/executor.cjs /out/opt/agent-server/executor.cjs \
 && touch -d @0 /out /out/opt /out/opt/agent-server /out/opt/agent-server/executor.cjs

FROM node:22-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb AS image
ENV ROBOTA_SERVER_BIND=0.0.0.0 NODE_OPTIONS=--disable-sigusr1
COPY --from=build --chown=root:root /out/ /
USER node
WORKDIR /home/node
EXPOSE 8080
ENTRYPOINT ["node", "--disable-sigusr1", "/opt/agent-server/executor.cjs"]
