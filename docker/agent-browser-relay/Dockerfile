# syntax=docker/dockerfile:1
FROM node:22-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb
WORKDIR /opt/relay
COPY --chown=root:root --chmod=0444 relay.mjs ./
USER node
ENTRYPOINT ["node", "--disable-sigusr1", "relay.mjs"]
