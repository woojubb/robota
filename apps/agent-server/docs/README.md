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

Staging (`--env staging`) is the same server on `staging-api.robota.io` and `staging-console.robota.io`, with its own data, secrets and executors. Its executors answer with the fixture stand-ins (`EXECUTOR_MODE`), so rehearsing a deploy there spends no provider budget.

**What a delivery needs**

- A Cloudflare credential for the account: the owner's `wrangler login`, or `CLOUDFLARE_API_TOKEN`.
- A Docker engine that builds `linux/amd64` images. If the default engine cannot, select one with `DOCKER_CONTEXT`.
- A key of the environment's `delivery-smoke` project in `DELIVERY_KEY`. The turn after a deploy runs as that project, so a delivery holds no operating power; an operator issues the key (`POST /v1/projects/<id>/keys`) and revokes it by id.

**Deliver** from a clean checkout of the commit to ship, pushed to origin, staging first:

```bash
DELIVERY_KEY=<a key of staging's delivery project> pnpm --filter robota-agent-server deliver --env=staging
```

```bash
DELIVERY_KEY=<a key of production's delivery project> pnpm --filter robota-agent-server deliver --env=production
```

The script pins the wrangler version, deploys the environment, and runs a model turn there. It stops at the first failure, and a failed turn names its reason. Each deployment's message names its commit, and the script prints the commit each environment ran before. Only the last ten deployments are listed, and secret changes count; when none of them names a commit, or the one named is not in the checkout, the script stops, and after checking the live commit you state it with `--live=<sha>`. Rolling back only the Worker in the dashboard does not revert the container image.

Every commit on `main` is delivered this way by the `Platform delivery` workflow: a staging job, then a production job that runs only if staging's turn succeeded. Each job uses its GitHub environment's `CLOUDFLARE_API_TOKEN` (a token limited to this account's Workers scripts and containers, account settings read, and Workers routes on `robota.io`) and `DELIVERY_KEY`; both environments deploy from `main` only.

**Undo** by dispatching the workflow with the commit to go back to, which must be a commit of `main`: `gh workflow run platform-deliver.yml -f commit=<sha>`. It delivers that commit again with that commit's own script, staging then production, and moves neither `main` nor a tag, so it also works while a release freezes `main`. Watch the run to its `delivering <sha>` line: only one run waits behind a running delivery, so a push that arrives meanwhile replaces a waiting dispatch, which is then dispatched again. The revert on `main` is the lasting undo and lands next; until it does, any other commit that lands there delivers the undone change again. A commit across a protocol change, a delivery whose live commit no listed deployment names, and any delivery while CI is down need a local `deliver`.

A deploy does three things:

1. It builds and pushes the image, and activates the new Worker. These steps are not transactional, so a failed push can leave the new Worker live.
2. The Durable Objects adopt the new code within 30 seconds (`code_update_strategy`). Until then the new Worker may reach objects that still run the previous code. A `wrangler secret put` deploys a version with the platform's default instead, so after one the objects may take up to five minutes.
3. Once the Worker is active, Cloudflare replaces the containers one at a time. Each old container is sent SIGTERM and may take up to 15 minutes to exit before its replacement starts.

A dispatch that reaches a container being replaced moves on to the other one, so runs keep starting during a deploy. A deploy that leaves the executor unchanged builds the same image and replaces no container; wrangler then prints `no changes` for the container application.

**A change to the command protocol** (`COMMAND_PROTOCOL_VERSION`) stops the script. Executors still running the old protocol could not settle the runs they hold, so such a commit is delivered quiesced:

1. Check out the commit each environment runs and, in `apps/agent-server`, deploy it so no run is admitted: `npx --yes wrangler@4.171.0 deploy --var MAX_ACTIVE_RUNS:0`, and the same with `--env staging`. Runs already admitted still finish.
2. Wait until no project has a queued or running run.
3. Check out the new commit and deliver it with `--protocol-change`, which skips the check; its own `MAX_ACTIVE_RUNS` admits runs again.

After any delivery, re-open console tabs, because a tab loads the new console only on reload.

## Secrets and variables

Plain variables are in `wrangler.jsonc` (`vars`): `MODELS`, `PROVIDER`, `PROVIDER_BASE_URL`, `PROVIDER_OPTIONS`, `SIGN_UP`, `MAIL_FROM`, `MEMBER_ACTIVE_RUNS`, `MEMBER_DAILY_UNITS`, `ACCOUNT_DAILY_UNITS`, `RUN_RETENTION_DAYS`, `API_HOST`, `CONSOLE_HOST`. `PROVIDER_OPTIONS` states the limits of each model in `MODELS`, so adding a model means adding its limits. `PROVIDER_BASE_URL` stays beside `PROVIDER` although the provider knows its own endpoint: an executor that predates `PROVIDER` reads only the URL, and without it would present the key to another vendor.

Sign-up is open on the hosted server, and an account works once its address is confirmed. `SIGN_UP: "closed"` closes it at the next delivery; an operator token or an admin account can create accounts either way. Account mail leaves through the Worker's `EMAIL` binding from `mail.robota.io`, a subdomain onboarded for sending on its own (`npx wrangler@4 email sending settings mail.robota.io`), so there is no mail credential and the main domain's mail policy is untouched. `ACCOUNT_LIMITER` bounds attempts per network and `MAIL_LIMITER` the requests that send mail over everyone, so a flood of them makes sign-up and recovery answer 429 in that location while it lasts, and signing in stays open. Sign-up stays closed, with a `platform.config` line, while any of these is not configured.

Secrets are set with `wrangler secret put <NAME>`, which reads the value from standard input. Cloudflare holds them write-only, and the Worker refuses to serve while a required one is missing, logging a `platform.config` line that names it.

| Secret             | What it is                                                                                                   | Kept outside the host                       |
| ------------------ | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------- |
| `OPERATOR_TOKENS`  | Operator bearer tokens.                                                                                      | Yes: a person presents it.                  |
| `GATEWAY_TOKEN`    | The token the gateway presents to the data host.                                                             | Yes: a rotation writes the old value again. |
| `EXECUTOR_TOKEN`   | The token the executor presents to the data host.                                                            | Yes, likewise.                              |
| `DISPATCH_TOKEN`   | The token the gateway presents to the executor.                                                              | Yes, likewise.                              |
| `PROVIDER_API_KEY` | The model provider key, this deployment's own.                                                               | No: a fresh key replaces it.                |
| `SESSION_SECRET`   | Signs console sessions; at least 32 characters. Replacing it signs everyone out.                             | No: a fresh value replaces it.              |
| `CONNECTION_KEYS`  | The keyring that seals connection and webhook secrets (`id:base64key`, comma-separated; the last key seals). | Yes, twice: nothing issues it again.        |

**What the operator keeps.** A value has a readable copy outside the host only where a later write must present the old value or a person presents it; every other secret is replaced by writing a fresh one. Each kept value is its own item in the operator's secret store, so replacing a token never rewrites the keyring. A value is written to the store first and to the host from the store, so a host write that fails is repeated from the store, and it moves through standard input or the environment of one command, never as an argument, into a log or into a file in the checkout. The keyring is the one value nothing can issue again: a second, encrypted copy belongs away from the machine that holds the store.

Each token takes a comma-separated list. The receiver accepts every value and the sender presents the first, so a token is rotated in three steps: add the new value, move it first, then remove the old one. A leaked operator token is replaced outright, since nothing is sealed under it. Internal tokens whose kept copy is in doubt are replaced together instead: deploy with `--var MAX_ACTIVE_RUNS:0`, wait until no run is queued or running, write three fresh values with one `wrangler secret bulk`, and deliver again. Until every host has the new values API calls may be refused, and a run may wait a minute or two for an executor that was awake to be restarted with them.

An executor reads its environment only when its container starts. Each minute the cron sweep checks whether a running executor started with the current values; if one did not, and no other is draining, it restarts that one and logs a `platform.executor` line. So after `wrangler secret put` the executors pick up the new value one at a time, each once the segments it is running end; the first restart comes once the objects run the new version (up to five minutes). Between two steps of a rotation, wait until every executor that was running has logged its restart; a stopped executor starts with the current values. An executor receives `DISPATCH_TOKEN` and presents `EXECUTOR_TOKEN`, so a step it has not picked up yet makes it refuse dispatches or be refused by the data host.

A connection key is retired in three steps: add the new key last in `CONNECTION_KEYS`; call `POST /v1/keyring/reseal` with an operator token until its `byKey` counts values under the new key only (each call moves up to 100, and `GET /v1/keyring` reads the counts); then remove the old key. The keyring goes to the data host alone, so these steps wait for no executor: reseal once `GET /v1/keyring` names the new sealing key. Before any keyring write, prove the kept copy with a restore drill: export `GET /v1/backup` and restore it into a local standalone server started with the kept keyring. A keyring that cannot open the backup is refused by name, and the same drill rehearses recovery. It proves the key that seals; a key being retired is proven by the reseal counts reaching zero under it. The drill reads the kept copy, not the encrypted second one, so make that one again when the new key is in the store and before the host has it: from the first value sealed under the new key, an earlier copy no longer opens everything.

**Spend.** Each run's usage records what the provider charged for it (`chargeMicroUsd`, millionths of a dollar) and how many calls stated no charge (`unstatedCharges`); the sum is the whole charge when there is no such call and the usage is `reported`. The provider's monthly cap on `PROVIDER_API_KEY` is the only money ceiling; project limits (`PUT /v1/projects/<id>/limits`) slow spending and do not bound it, and `MEMBER_DAILY_UNITS` bounds what all projects of people who signed up may use together in a day and `ACCOUNT_DAILY_UNITS` what one person's may. Both count each capability on its own and only settled usage, so runs in flight finish past them. `MEMBER_ACTIVE_RUNS` keeps the rest of `MAX_ACTIVE_RUNS` for the projects an operator made, so strangers cannot keep those from running. A model call the provider refuses ends the run with a reason naming the kind of failure, such as a spent budget or a refused key. Nothing retries or falls back, so production runs fail with that reason until the operator raises the cap or replaces the key.

**After a leak or a lost machine.** A leaked deploy credential can deploy any code and so read every Worker secret: reissue it, replace every secret, check the deployments for one that is neither a delivery nor a secret write of your own, and compare the directory with an earlier backup. A leaked operator token: replace it and make the same comparison. A lost machine: revoke its sessions with the code host, the deploy host and the provider first, check `main` for commits nobody made, then replace everything its store held.

**Backup.** `GET /v1/backup` with an operator token returns the directory (accounts, projects, keys, connections, webhooks; no runs, events or usage) as one document sealed with the connection keyring, with its counts. `POST /v1/backup/restore` with that document restores it into an empty deployment that holds the same keyring and the same record schema. A backup travels whole in one request, so a directory larger than about 1 MB is refused when exported. Cloudflare's point-in-time recovery of the data object (30 days) remains the way back for everything else.

## Signals

The `Platform canary` workflow runs a model turn through the production run API every hour with the `canary` project's key (`PLATFORM_CANARY_KEY`). A turn that fails, or waits more than a minute for an executor, comments on the incidents issue (`PLATFORM_INCIDENTS_ISSUE`) with the run's reason and fails the run.

Once a minute the cron sweep logs a `platform.sweep` line, but only when it redispatched, interrupted, expired, abandoned, delivered or dropped anything. Once an hour it logs a `platform.data` line with the data object's database size. Read both in the Worker's observability logs.
