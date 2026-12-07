# robota-agent-server

The server Robota deploys: `@robota-sdk/agent-platform` composed with the Robota capabilities. What it promises is in [SPEC.md](SPEC.md). This file says how to run and deploy it.

## Run locally

```bash
pnpm --filter robota-agent-server build
```

```bash
ROBOTA_SERVER_OPERATOR_TOKENS=<token> ROBOTA_SERVER_EXECUTOR=fixture node apps/agent-server/dist/server.cjs
```

`../src/config.ts` lists every `ROBOTA_SERVER_*` variable. `ROBOTA_SERVER_EXECUTOR=fixture` answers runs with deterministic stand-ins, so no provider key is spent.

## Deploy the hosted server

The hosted server is `api.robota.io` (machines) and `console.robota.io` (people), on Cloudflare. It has three parts:

- the Worker, which is the gateway;
- the `PlatformData` Durable Object, which holds the data;
- the `Executor` containers, two named instances that run the runs.

`../wrangler.jsonc` describes all three. The Worker bundles the workspace packages from source, and the container image is built from the repository root (`docker/agent-server/Dockerfile`), so no package needs building first. The image holds only the executor bundle (`src/executor-main.ts`).

**What the deploy needs**

- A Cloudflare credential for the account: the owner's `wrangler login`, or `CLOUDFLARE_API_TOKEN`.
- A Docker engine that builds `linux/amd64` images. If the default engine cannot, select one with `DOCKER_CONTEXT`.

**Deploy** from a clean checkout of the commit to ship. The script pins the wrangler version production is deployed with:

```bash
pnpm --filter robota-agent-server deploy:production
```

`wrangler deploy` does three things:

1. It builds and pushes the image, and activates the new Worker and Durable Object code. These steps are not transactional, so a failed push can leave the new Worker live.
2. Once the Worker is active, it replaces the containers one at a time.
3. Each old container is sent SIGTERM and may take up to 15 minutes to exit before its replacement starts.

A dispatch that reaches a container being replaced moves on to the other one, so runs keep starting during a deploy. A deploy that leaves the executor unchanged builds the same image and replaces no container; wrangler then prints `no changes` for the container application.

**Check after deploying**

- `GET https://api.robota.io/readyz` answers `200`.
- Re-open any console tab, because it loads the new console only on reload.
- If the change touched runs, start one run through the console playground and see it finish.

**Undo** by deploying the previous verified commit the same way. Rolling back only the Worker in the dashboard does not revert the container image.

## Secrets and variables

Plain variables are in `wrangler.jsonc` (`vars`): `MODELS`, `PROVIDER_BASE_URL`, `SIGN_UP`, `API_HOST`, `CONSOLE_HOST`.

Sign-up is closed on the hosted server. An operator token or an admin account creates each account with `POST /v1/accounts`, and the person changes the password after signing in.

Secrets are set with `wrangler secret put <NAME>`. Cloudflare holds them write-only, and the owner keeps the only readable copy outside Cloudflare in `~/.local/share/robota-agent-server/cloudflare-secrets.json`.

| Secret             | What it is                                                                                                                                 |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `OPERATOR_TOKENS`  | Operator bearer tokens, comma-separated so they can be rotated.                                                                            |
| `GATEWAY_TOKEN`    | The token the gateway presents to the data host.                                                                                           |
| `EXECUTOR_TOKEN`   | The token the executor presents to the data host.                                                                                          |
| `DISPATCH_TOKEN`   | The token the gateway presents to the executor.                                                                                            |
| `PROVIDER_API_KEY` | The model provider key.                                                                                                                    |
| `SESSION_SECRET`   | Signs console sessions; at least 32 characters.                                                                                            |
| `CONNECTION_KEYS`  | The keyring that seals connection and webhook secrets (`id:base64key`, comma-separated). The last key seals. See below for retiring a key. |

Each token takes a comma-separated list. The receiver accepts every value and the sender presents the first, so a token is rotated in three steps: add the new value, move it first, then remove the old one.

An executor reads its environment only when its container starts. Each minute the cron sweep checks whether a running executor started with the current values; if one did not, and no other is draining, it restarts that one and logs a `platform.executor` line. So after `wrangler secret put` the executors pick up the new value one at a time, each once the segments it is running end. Between two steps of a rotation, wait until every executor that was running has logged its restart; a stopped executor starts with the current values. An executor receives `DISPATCH_TOKEN` and presents `EXECUTOR_TOKEN`, so a step it has not picked up yet makes it refuse dispatches or be refused by the data host.

A connection key is retired in three steps: add the new key last in `CONNECTION_KEYS`; call `POST /v1/keyring/reseal` with an operator token until its `byKey` counts values under the new key only (each call moves up to 100, and `GET /v1/keyring` reads the counts); then remove the old key.

**Backup.** `GET /v1/backup` with an operator token returns the directory (accounts, projects, keys, connections, webhooks; no runs, events or usage) as one document sealed with the connection keyring, with its counts. `POST /v1/backup/restore` with that document restores it into an empty deployment that holds the same keyring and the same record schema. A backup travels whole in one request, so a directory larger than about 1 MB is refused when exported. Cloudflare's point-in-time recovery of the data object (30 days) remains the way back for everything else.

## Signals

Once a minute the cron sweep logs a `platform.sweep` line, but only when it redispatched, interrupted, expired, abandoned or delivered anything. Once an hour it logs a `platform.data` line with the data object's database size. Read both in the Worker's observability logs.
