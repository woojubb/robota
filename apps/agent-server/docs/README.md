# robota-agent-server

The server Robota deploys: `@robota-sdk/agent-platform` composed with the Robota capabilities. What it promises is in [SPEC.md](SPEC.md). This file says how to run and deploy it.

## Choose the entry point

- A client application uses `@robota-sdk/agent-platform/client` or its durable `/caller` and the agent request `@robota-sdk/agent-platform-robota/contract`.
- A headless deployment supplies capability offers to `@robota-sdk/agent-platform`. The default gateway has no UI. For member web tools the deployment supplies explicit per-run ceilings and must recheck the selected profile at execution.
- This server supplies the [hosted policy](../src/hosted.ts), [web offer](../src/web-offer.ts) and [presentation](../src/console/index.ts). The optional `@robota-sdk/agent-platform-console` renders host descriptions. Only the browser role mounts it on the split public deployment.

## Run locally

The [application tool example](application-tools.md) covers approval, recovery and replay against a local server with fixture responses.

```bash
pnpm --filter robota-agent-server build
```

```bash
ROBOTA_SERVER_OPERATOR_TOKENS=<token> ROBOTA_SERVER_EXECUTOR=fixture node apps/agent-server/dist/server.cjs
```

`../src/config.ts` lists every `ROBOTA_SERVER_*` variable. `ROBOTA_SERVER_EXECUTOR=fixture` answers runs with deterministic stand-ins, so no provider key is spent.

## Deploy the hosted server

The hosted server is `api.robota.io` (machines) and `console.robota.io` (people), on Cloudflare. It has four parts.

- the Worker, which is the gateway;
- the `PlatformData` Durable Object, which holds the data;
- two on-demand `Executor` containers serve existing traffic. A separate pair serves assigned projects only.
- each independent public browser task gets a dedicated `BrowserRenderer` container. Each environment permits up to three managed instances, each with 1 vCPU, 3 GiB of memory and 4 GB of disk. Each instance sleeps after one minute of inactivity. Idle instances can still occupy slots before they sleep.

`../wrangler.jsonc` describes the bindings. The Worker bundles the workspace packages from source, and the container image is built from the repository root (`docker/agent-server/Dockerfile`), so no package needs building first. The image holds only the executor bundle (`src/executor-main.ts`).

Staging (`--env staging`) is the same server on `staging-api.robota.io` and `staging-console.robota.io`, with its own data, secrets and executors. Its executors answer with the fixture stand-ins (`EXECUTOR_MODE`), so rehearsing a deploy there spends no provider budget.

**What a delivery needs**

- A Cloudflare credential for the account: the owner's `wrangler login`, or `CLOUDFLARE_API_TOKEN`.
- A Docker engine that builds `linux/amd64` images. If the default engine cannot, select one with `DOCKER_CONTEXT`.
- A key of the environment's `delivery-smoke` project in `DELIVERY_KEY`. The run after a deploy is that project's, so a delivery holds no operating power; an operator issues the key (`POST /v1/projects/<id>/keys`) and revokes it by id.

Production delivery checks use a 50,000-unit daily project allowance. At the observed main delivery cadence,
the former 20,000-unit allowance ran out before the UTC day ended. Before production upload, the script reads
`/v1/usage` with `DELIVERY_KEY` to identify its project. If it still has the former allowance, the data host
raises it once only when the id matches a unique active operator project named `delivery-smoke`; the key,
used units and other limits stay as they were. A missing or ambiguous target is unchanged, and delivery
stops before the paid run unless the new allowance is visible. An operator may change the allowance later
without this migration overriding it.

**Deliver** from a clean checkout of the commit to ship, pushed to origin, staging first:

```bash
DELIVERY_KEY=<a key of staging's delivery project> pnpm --filter robota-agent-server deliver --env=staging
```

```bash
DELIVERY_KEY=<a key of production's delivery project> pnpm --filter robota-agent-server deliver --env=production
```

The script pins the wrangler version, deploys the environment, and has an agent run there call a tool, which the script answers. It checks the deployed Worker version and an opaque fingerprint of the executor configuration. When the executor image or configuration changed, it waits for both named executors to have the new configuration and for Cloudflare to report no old container instance before the run check. The wait is bounded to 32 minutes so a stuck drain fails staging instead of silently advancing to production. An unchanged executor takes the immediate run-check path. A failed run names its reason. When the executor changed, a successful run is required even in production. When only the model provider's budget is spent on an unchanged executor in production, the delivery stands with a loud warning, because otherwise nothing could be delivered until the operator ends the cause at the provider. Each deployment's message names its commit, and the script prints the commit each environment ran before. Only the last ten deployments are listed, and secret changes count; when none of them names a commit, or the one named is not in the checkout, the script stops, and after checking the live commit you state it with `--live=<sha>`. Rolling back only the Worker in the dashboard does not revert the container image.

Both environments also check the retirement body limit with the same project key. A compact 131,087-byte proof must reach the 400 run ID refusal and one extra byte must return 413 `payload_too_large`. The one-character ID fails validation before storage, so these checks create no run or retirement. The hourly canary skips them.

On a `main` push, the `Platform delivery` workflow compares each staging and production Worker's active deployment commit with the target commit and the affected workspace package closures. It deploys only the components whose inputs changed; a server change also delivers Front Desk and the assistant. If the preceding delivery, live deployment, commit ancestry, or workflow version cannot be verified, it delivers all three. The first push that changes the workflow takes this full path. A manual dispatch of an earlier `main` commit takes that commit's full delivery path. When neither environment needs a deployment, the run records `no-deployment`. Every actual server deployment still runs the model and tool check.

The server job gates Front Desk and assistant staging. Production waits for the required staging jobs; assistant production precedes Front Desk production, which checks that the assistant holds the former hostname before releasing its route. Each job uses its GitHub environment's `CLOUDFLARE_API_TOKEN` (a token limited to this account's Workers scripts and containers, account settings read, and Workers routes on `robota.io`); the server jobs also use `DELIVERY_KEY`. Both environments deploy from `main` only. The routine assistant delivery can check health alone; the initial hostname takeover requires the strict manual live check in [its opening runbook](../../assistant/docs/README.md).

**Undo** by dispatching the workflow with the commit to go back to, which must be a commit of `main`: `gh workflow run platform-deliver.yml -f commit=<sha>`. It delivers that commit again with that commit's own script, staging then production, and moves neither `main` nor a tag, so it also works while a release freezes `main`. The same dispatch, with the newest commit, gets an urgent fix of the server out while either service is broken on staging: a dispatched server delivery waits for the server on staging, not for Front Desk or the assistant. For a target after the assistant opened, undo delivers both services at that commit. For a target before it opened, the Assistant jobs are skipped and the older Front Desk commit takes `desk.robota.io` back; the Assistant Worker and its five-minute cron remain at their current version. A platform dispatch to a pre-opening commit does not roll back a faulty Assistant runtime: deliver a forward fix or use an Assistant-specific, schema-compatible recovery. A target from before Front Desk moved may drop `frontdesk.robota.io`. To restore the newest versions after an undo, deliver from the newest commit in `apps/assistant` and then in `apps/agent-desk`: `pnpm build`, then `npx --yes wrangler@4.171.0 triggers deploy --env ''`. Where Front Desk's live data is already of a newer schema than the commit writes, Front Desk's delivery refuses and Front Desk stays as it is; the server goes back without it, so check then that Front Desk still answers. SQLite's retired-run migration also advances the storage schema: an older server binary cannot reopen it. The workflow refuses an undo to a commit with an older storage schema; deliver a forward fix instead. Watch the run to its `delivering <sha>` line: only one run waits behind a running delivery, so a push that arrives meanwhile replaces a waiting dispatch, which is then dispatched again. The revert on `main` is the lasting undo and lands next; until it does, any other commit that lands there delivers the undone change again. A commit across a protocol change, a delivery whose live commit no listed deployment names, and any delivery while CI is down need a local `deliver`.

The undo workflow compares the target server's storage schema with current `main` before running the target's delivery script, because an older script cannot protect a newer store. This can conservatively refuse a target even when the newer schema never reached the environment. In that case, identify the live commit from the deployment history, verify its storage schema is no newer than the target's, then deliver locally from the target checkout with `--live=<sha>`. A local delivery needs the live commit even with `--protocol-change`; that option does not waive storage compatibility. Do not restore a directory-only backup to recover fences: it contains neither runs nor retired IDs.

A deploy does three things:

1. It builds and pushes the image, and activates the new Worker. These steps are not transactional, so a failed push can leave the new Worker live.
2. The Durable Objects adopt the new code within 30 seconds (`code_update_strategy`). Until then the new Worker may reach objects that still run the previous code. A `wrangler secret put` deploys a version with the platform's default instead, so after one the objects may take up to five minutes.
3. Once the Worker is active, Cloudflare replaces the containers one at a time. Each old container is sent SIGTERM and may take up to 15 minutes to exit before its replacement starts.

A dispatch that reaches a container being replaced tries the other instance in its pool. Replacing four running executors in sequence may take up to an hour. Stopped instances start on demand with the current configuration. A new limit enforced by executors takes full effect only after all running instances have been replaced. A deploy that leaves the executor unchanged builds the same image and replaces no container; wrangler then prints `no changes` for the container application. A deployment that changes only executor variables also waits for running executors to restart with those values.

**A change to the command protocol** (`COMMAND_PROTOCOL_VERSION`) stops the script. Executors still running the old protocol could not settle the runs they hold, so such a commit is delivered quiesced:

1. Check out the commit each environment runs and, in `apps/agent-server`, deploy it so no run is admitted: `npx --yes wrangler@4.171.0 deploy --var MAX_ACTIVE_RUNS:0`, and the same with `--env staging`. Runs already admitted still finish.
2. Wait until no project has a queued or running run.
3. Check out the new commit and deliver it with `--protocol-change`, which skips the check; its own `MAX_ACTIVE_RUNS` admits runs again.

After any delivery, re-open console tabs, because a tab loads the new console only on reload.

## Secrets and variables

Plain variables are in `wrangler.jsonc` (`vars`): `MODELS`, `PROVIDER`, `PROVIDER_BASE_URL`, `PROVIDER_OPTIONS`, `WEB_SEARCH`, `SIGN_UP`, `MAIL_FROM`, `MEMBER_ACTIVE_RUNS`, `MEMBER_DAILY_UNITS`, `ACCOUNT_DAILY_UNITS`, `MEMBER_DAILY_RUNS`, `ACCOUNT_DAILY_RUNS`, `RUN_RETENTION_DAYS`, `ENVIRONMENT`, `API_HOST`, `CONSOLE_HOST`. `PROVIDER_OPTIONS` states the limits of each model in `MODELS`, so adding a model means adding its limits, and in `routing` the only company that may serve them: the privacy policy names it, so change both together. `PROVIDER_BASE_URL` stays beside `PROVIDER` although the provider knows its own endpoint: an executor that predates `PROVIDER` reads only the URL, and without it would present the key to another vendor.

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

**Spend.** Each run's usage records what the provider charged for it (`chargeMicroUsd`, millionths of a dollar) and how many calls stated no charge (`unstatedCharges`); the sum, which holds the model calls and the web searches, is the whole charge when there is no such call and the usage is `reported`. Project limits (`PUT /v1/projects/<id>/limits`) count units, not money. A member's project gets `MEMBER_LIMITS` of the kit when it is made and otherwise keeps them. One-time migrations raise stored member project limits from 200,000 to 400,000 and then from 400,000 to 1,000,000 without resetting usage. A historical custom limit of exactly 400,000 cannot be distinguished from that former default and is raised too; the earlier 200,000 migration has the same ambiguity. Other custom values and operator projects stay as they were. A later explicit limit change is kept because each migration runs once. `MEMBER_DAILY_UNITS` bounds what all projects of people who signed up may use together in a day and `ACCOUNT_DAILY_UNITS` what one person's may, also after they delete their account and sign up again. Both count each capability on its own. A model call that was cancelled or lost counts as an estimate (`estimatedUnits`), so stopping calls spends the day as well. A run stops before it uses more than what was left when it started, but runs working at once each see the same remainder, so a day can end past a limit by what was left for each of them but one. `MEMBER_ACTIVE_RUNS` keeps the rest of `MAX_ACTIVE_RUNS` for the projects an operator made, so strangers cannot keep those from running. A model call the provider refuses ends the run with a reason naming the kind of failure, such as a spent budget or a refused key. Nothing falls back to another provider, so production runs fail with that reason until the operator ends the cause at the provider.

**Agent tools.** In the project, open **Agent tools**, add a named profile and select it under **Playground**. A program passes `{ "input": "Weather in Seoul today?", "agentProfile": "travel" }` to `agent.run@1` on that project. Profiles and MCP connections use the same namespace. Changing the kind requires deleting the old entry first. Different names let several agents use different tool selections. Omitting the profile selects no saved tools. An application can pass `"builtins": { "weather": true, "dailyFortune": true, "timeZone": "Asia/Seoul" }` instead. A profile and inline `web` or `builtins` cannot be combined. Changes affect new runs. Read the old run by id after an uncertain submission before changing its profile.

**City weather.** The weather switch offers the operations this host can serve. Each uses the coordinates of a supported Korean city centre. Keep the decoded [KMA service key](https://www.data.go.kr/data/15084084/openapi.do) in the `KMA_KEY` secret on the agent server. A standalone host uses the same names prefixed with `ROBOTA_SERVER_`. Set matching capabilities on split gateway and executor hosts.

- `weather_observation` uses KMA's `getUltraSrtNcst` for the latest hourly measurement, allowing ten minutes for publication. Cite the time in KST and the source. The host rejects a wrong grid, a mismatched hour, a forecast or missing temperature. Report an unavailable observation as an error. Never substitute a prediction or a search result. A host without the key has no live observation source.
- `weather_forecast` predicts today or tomorrow for the reported hours. It tries KMA's `getVilageFcst` first when configured. `MET_NORWAY=1` enables the [international forecast](https://api.met.no/weatherapi/locationforecast/2.0/documentation) after human [terms acceptance](https://docs.api.met.no/doc/TermsOfService.html). Attribute adapted data to MET Norway under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), show sources, and use an identifying contact for your deployment.
- Staging fixtures produce synthetic observations with `[fixture:observation]` and synthetic forecasts with `[fixture:weather]`. Confirm both separately in production by inspecting the tool name, source and observation time or forecast period.

**Public browser.** After the platform and executors have rolled out, an operator project with web access can include `"web": {"searches":1,"pages":2,"browser":true}` in a run. The executor fetches only a public HTTPS address from the current question or search results, then at most eight same-origin stylesheets, images and scripts. It checks addresses, redirects and site rules. It sends the document to a private outbound handler which checks the executor token and forwards no credentials. The browser has no outbound internet. Inline scripts and selected JavaScript files can run under a restrictive policy. The renderer cannot sign in, submit forms, open popups or load additional resources. Live data and third-party scripts are unavailable. Some pages may render incompletely.

Each time the executor opens a public browser task, it generates a fresh random routing value. A checked link, button click or release stays within that task. Even another request from the same person for the same URL gets a separate container. The routing value never comes from the app, model or website. The managed route uses it to name a single container. The [optional Linux route](../../../docker/agent-browser-relay/README.md) receives it alongside the checked request in a JSON envelope limited to 12 MiB. Neither route falls back to a shared browser.

Deploy the isolated relay before enabling Linux access. Refresh the executors together with the gateway. Mixed versions refuse browser requests because the private routes changed. Drain active tasks before a rollback and disable test access until the relay and gateway agree on the protocol.

The SDK can request a separate same-origin GET for one observed single-field search form. It takes the public term and exact page from the current request, such as `Search "gardens" on https://www.example.org/`. The site receives that term in the URL. The renderer never receives account cookies or a model-supplied form payload. Search costs one search plus the page view. Each view consumes a page, shares the existing run limits and incurs container usage. A busy or missing renderer means the view is unavailable.

Only a validated browser tool result carries an optional JPEG capture. Treat steps as private run data subject to platform retention. Keep captures out of logs. With a vision-capable model, set both `web.browser` and `web.browserVision` to true and allow at least two pages to inspect and click. This sends the latest public screenshot to the model on the next call. With `web.compareClick` also enabled, the first model call after a successful click sees both public views in order. The extra input image counts toward the model budget. The executor holds a one-use reference to the same tab for up to 45 seconds. A busy renderer can return a view without targets. A checked link goes through a new public read. A button can change the offline page locally. Closed tabs, stale controls or lost responses require a new observation. Run records never contain tab references. Stop asking for browser views before rolling back the server. Leave the additive browser binding migration in place for a forward repair. For an offline check, build with `docker build -t browser-check docker/agent-browser` from the repository root and run `docker run --rm --cpus=1 --memory=3g --network none --entrypoint node browser-check /opt/agent-browser/smoke.mjs`.

**Web.** For a member project, enable **Web search**, **Read pages** or the read-only browser under **Agent tools**. Review the destinations and grant consent for this project. Save the profile. All keys in the same project can now request the selected tools. A draft without consent grants nothing. Use `agentProfile` to select the profile by name or send `"web": {"searches":1,"pages":2}` when one profile covers both. Inline browser use also requires `"browser":true`. Check `GET /v1/project/capabilities` with the backend key before submitting. To withdraw the grant, clear consent or delete the profile. Remove any other profiles covering the same tools to disable them project-wide. Revocation stops new lookups and cannot recall data already sent.

Set `PROJECT_WEB=1` on the hosted deployment or `ROBOTA_SERVER_PROJECT_WEB=1` on the Node gateway and executor to permit member opt-in. Leave it unset to keep the existing operator-only policy. Deploy the supporting executor and the data disclosure before enabling member access. Member runs allow one logical search and two pages including browser views, even across waits. Ask for a public phrase present in the current input. Model screenshots, uploaded images and clicks remain restricted to the operator workflow.

**Search routing.** Configure only services your users have been told about. Keep credentials out of profiles. `SEARXNG_URL` selects a trusted HTTPS endpoint accepting form POST and JSON results. Empty or failed searches fall through to the configured gateway. To enable that gateway, set both `WEB_SEARCH` and `PROVIDER` to `vercel-ai-gateway` because they share the provider key. Either search path can run alone. Staging's `[fixture:search]` uses synthetic results.

Brave is confined to the temporary search viewer in [Desk](../../assistant/docs/README.md). Set `BRAVE_SEARCH_KEY` only on the assistant Worker. Remove legacy search keys from the agent server after upgrading. The server ignores them to keep Brave results out of stored runs and model prompts.

- _Where the words go._ SearXNG receives only a search query and format. The gateway sends the query to Parallel, then to Perplexity if Parallel fails or finds nothing. The model that passes the query on is the default model under the same `routing`. `routing` binds the model call only, so what the two search companies keep is theirs to say. An app that lets people search names them in its own privacy text.
- _What it costs._ Every gateway attempt can incur a charge, including empty results. SearXNG has no gateway charge. Reading a page counts only the tokens of its text. For member web grants, usage detail separates logical searches (`webLookupSearches`), pages (`webPages`), the subset rendered in a browser (`webBrowserPages`), known search charges (`webChargeMicroUsd`) and attempts with an unknown charge (`webUnstatedCharges`). The aggregate `chargeMicroUsd` already includes reported search costs. Do not add them twice or interpret an unknown cost as zero. The tokens the search itself used are no units of the project, so units do not bound the cost: the bounds are the searches a run may make and what the app allows each person.
- _A failing service._ The log says `web search with parallel failed` (or `perplexity`) with the kind of error and its status, never the query. While only the first fails, searches go on at the higher price.
- _Turning it off._ Unset `SEARXNG_URL`, set `WEB_SEARCH` to `""` and deliver. From then on a run that asks for web is refused with 403, so the app that asks must stop asking. Executors take the change one at a time, as any value, also when it is turned on: until all running instances have restarted, a run that asks for web can fail with `agent.run/web-unsupported`.

### Reserved capacity

Only the deployment can allocate the reserved pool. Check the owner and project IDs under **Settings** as an operator. The pool fits one member account. A project without an owner cannot use it. Verify that other projects of the same owner keep their shared limits. A standard assignment gives the project four slots. A reviewed peak allocation gives it all six account slots. The daily ceilings for each come from [the approved schedule](../src/supply-rates.json).

Keep tenant identifiers out of Git, workflow logs and command arguments. Both checked-in `RESERVED_CAPACITY` maps are empty. A private host can set that map to `{ ownerId, projects: { [projectId]: 'standard' | 'peak' } }` for an independently funded simulation. For an operator-sponsored project leave the map empty and supply a private Worker binding named `SPONSORED_CAPACITY`. Provide one JSON string with exactly four fields, `ownerId`, `projectId`, `tier` (standard or peak) and `monthlyUsdCents` (a positive whole number). Invalid or conflicting bindings leave the pool unassigned. Use the target environment's secret management channel. Writing the binding deploys a new version. Check the Worker revision and project usage again after changes.

The sponsor covers gross USD quotes up to that project's UTC monthly limit. The host counts unresolved holds and rechecks the allowance before each outside step. The allowance never funds a customer's wallet, consumes personal credit, enrolls a customer or authorizes collection. The customer's invoice remains zero. The allowance bounds supply estimates only. Monitor upstream costs separately because searches can attempt more than one provider. The assignment grants no permission for web access. Removing the binding returns new work to ordinary limits and prevents further sponsored steps. Keep storage schema 5 or later when repairing a deployment that has read sponsored operations.

Shared work stays on executors 0 and 1. Reserved work, including redispatch, stays on 2 and 3. Both pools stop accepting new work when `MAX_ACTIVE_RUNS` is zero. The host counts a run once on admission, including a cancelled run, and releases a concurrent slot while it waits for input. A resumed segment reserves units again without counting another start. Daily unit limits apply per capability. In-flight holds reduce subsequent allowances. A model's final output can still exceed the preflight estimate. The host stops new reservations when the database reaches 4 GB, leaving 6 GB for existing activity and in-flight writes.

Run the full offline workload from the repository root with `VITEST_CAPACITY_FULL=1 pnpm --filter robota-agent-server test capacity-rehearsal.test.ts --reporter=verbose --silent=false`. It replays the approved monthly target plus margin at the specified peak arrival rate, using a virtual clock and the hosted SQLite adapter. Each synthetic run includes two model calls and one paid search. It checks held amounts, settlement, quotes and zero due. The first day uses four bytes per token plus the final answer to estimate retained size. Later days use compact bodies. Use the authenticated delivery measurements to check startup and storage before allocating the pool. Qualify real throughput before using it for application traffic. The rehearsal makes no provider or payment requests.

### Verify a live workload

Use a dedicated, approved member project with a peak allocation, web search consent and no concurrent traffic. Confirm a positive allowance for the full reference month plus pending reservations. Check the deployment's `platform.capacity` log. A stopped executor becoming fresh measures startup. A fresh executor measures warm response only. Add 30 days of estimated storage growth to the measured database size and allow for other traffic before the 4 GB admission threshold.

The following opt-in commands use an existing temporary project key on standard input and incur real model and search costs. Use a single private budget path outside the checkout for the entire examination. No key is saved. The pilot sends one public query. Adjust the optional padding count and requested word count to approach the target tokens without truncation. Inspect the pilot before starting the 44-run sample. Here `$keyReader` is the operator's local command that emits the temporary key.

```sh
"$keyReader" | node apps/agent-server/scripts/qualify-capacity.mjs --production --pilot "$budget" 1900 1320
"$keyReader" | node apps/agent-server/scripts/qualify-capacity.mjs --production --sample "$budget" 1900 1320
```

The local counter limits starts to 60. It stops scheduling at a reported or projected $2 provider cost and on errors or missing usage. In-flight work may still finish and incur additional provider cost. Investigate unreconciled requests before any further test. Never reset counters to hide incomplete work. Revoke the temporary key and restore the prior web grant afterwards.

Compare completed calls, delivered sources, overlapping server intervals and the measured input and output rates with the tenfold peak in the schedule. Elapsed time includes draining the last requests. Check projected gross usage against the operator grant and compare provider cost with the available upstream balance separately. A passing sample applies to that workload and time window. It secures no future provider quota.

**Store.** A finished run stays for `RUN_RETENTION_DAYS` in the one data object, which holds at most 10 GB. `MEMBER_DAILY_RUNS` and `ACCOUNT_DAILY_RUNS` bound the runs that people who signed up may start in a day, whatever the runs use, so runs that cost nothing cannot fill it. With the defaults, shared member usage alone is estimated at less than half the store even when every day is used up. 500 runs of the largest result there is (256 KiB) and 2,000,000 units of each capability at 16 bytes for a unit of both, which is more than ordinary runs keep, come to 4.9 GB in 30 days. That is a bound for ordinary use; watch the `platform.data` line.

**After a leak or a lost machine.** A leaked deploy credential can deploy any code and so read every Worker secret: reissue it, replace every secret, check the deployments for one that is neither a delivery nor a secret write of your own, and compare the directory with an earlier backup. A leaked operator token: replace it and make the same comparison. A lost machine: revoke its sessions with the code host, the deploy host and the provider first, check `main` for commits nobody made, then replace everything its store held.

## An abusive developer

Suspending a project (`POST /v1/projects/<id>/suspend`) stops that project only: its owner can delete it and make another. To stop the person, use an operator token on the API host:

1. Find the account. `GET /v1/projects` names each project's `ownerId`, and `GET /v1/accounts` each account's id and address. A project without an `ownerId` is the operator's own; Robota Front Desk is one, so what someone did through Front Desk is handled in [its README](../../agent-desk/docs/README.md), never by stopping that project.
2. Stop it: `POST /v1/accounts/disable` with `{"account":"<id or address>"}`. It is signed out and cannot sign in, its keys stop working, what it runs is cancelled, its projects are suspended, it gets no mail, and its address cannot sign up again, nor can the same mailbox with another tag (`name+tag@`). Accounts that mailbox already has under another spelling keep working: disable each. An address that has no account, such as one already deleted, can be disabled the same way, and the answer says so.
3. Look at what it did, with `GET /v1/projects/<id>/runs` and the event log (`GET /v1/events`), and tell the person why where that is possible.
4. If it was a mistake, `POST /v1/accounts/enable` with the same body undoes all of it, except that the person signs in again.
5. Otherwise delete the account, `DELETE /v1/accounts/<id>`, once a run still working has ended. That erases its address, projects and runs. What stays is a digest of the address, for as long as the ban lasts: until `enable` is called with the address. Until the account is deleted, its address and projects stay as they are.

Another address is another person to the server. Against many of them, `MEMBER_DAILY_UNITS`, `MEMBER_DAILY_RUNS` and `MEMBER_ACTIVE_RUNS` already bound what everyone who signed up can use together; to let nobody else in, set `SIGN_UP` to `"closed"` and deliver.

## Getting data back

There are two ways back, for two kinds of loss.

**The whole data object, to a time in the last 30 days.** Cloudflare keeps a log of the object and can restore it, only as a whole. These commands do it, in one shell; the token is read without being shown and never becomes an argument:

```bash
read -rs OPERATOR_TOKEN
```

```bash
api() { printf 'authorization: Bearer %s' "$OPERATOR_TOKEN" | curl -sS -H @- -H 'content-type: application/json' "$@"; echo; }
```

Which environment answers, and which times it accepts: the last minute is not among them. The restore lands on the last mark the log has before the time you name, up to about ten seconds earlier, so name a moment shortly before the damage. Choose one after the data first existed; what Cloudflare does with an earlier one is not documented:

```bash
api https://api.robota.io/v1/data/recovery
```

Name the time, with its zone. Without the sentence nothing changes, and the refusal spells out the sentence it needs:

```bash
TO=2026-01-31T08:00:00Z
```

```bash
api https://api.robota.io/v1/data/recovery -d "{\"to\":\"$TO\"}"
```

Restore. Keep the `undo` it answers; it is in the log's `platform.restore` line too. The object then restarts, and calls fail for a moment:

```bash
api https://api.robota.io/v1/data/recovery -d "{\"to\":\"$TO\",\"confirm\":\"restore production to $TO\"}"
```

To take the restore back, set `TO` to that `undo` and send the last command again. On staging the host is `staging-api.robota.io` and the sentence says `staging`.

The route is answered by the object itself. If the object cannot start, because a delivery broke it, deliver working code first (**Undo**, above) and restore then.

It brings back everything the object held then: accounts, projects, keys, connections, webhooks, runs, usage and the event log. It also undoes everything done since, for everyone:

- Keys made since are gone, and what uses one stops. Robota Front Desk does when its `PLATFORM_KEY` is one: visitors are told it is unavailable, and the canary's question to its guide agent fails. `api https://api.robota.io/v1/projects/<Front Desk's project>/keys` lists the keys there are; when Front Desk's is missing, make one (`POST` to the same address with `{"label":"desk"}`) and set it in `apps/agent-desk` with `npx wrangler@4 secret put PLATFORM_KEY`. Look for `DELIVERY_KEY` and `PLATFORM_CANARY_KEY` in the same way.
- Accounts and projects made since are gone, and so are their runs. Runs working at the restore are lost and not metered.
- Runs that waited for an executor at the chosen time are started again when that time is less than 30 minutes ago, and are paid for twice. Older ones fail as unavailable. A caller who sends a run made since once more, with its id, also starts it again.
- What was deleted since is back. Delete the accounts and projects people had deleted again, because the privacy policy promised it.
- Accounts disabled since work again, revoked keys open again, and passwords are the old ones. Disable and revoke them again.
- Tokens that a connection renewed since may be refused, and then need a new sign-in; a connection key retired since is needed again.
- Event numbers are used a second time, so a reader of the event log and the receivers of webhooks may skip or repeat events.

So it is for data lost or damaged for everyone, soon after it happened, and not for one person's mistake. It does not work on a local machine. On staging it has been rehearsed in both directions; each took about a second.

**The directory, into an empty deployment.** `GET /v1/backup` with an operator token returns the accounts, projects, keys, connections, webhooks and banned addresses, sealed with the connection keyring, with its counts. It holds no runs, events or usage, no revoked key and no address nobody confirmed. `POST /v1/backup/restore` restores it into a deployment that has no accounts or projects and holds the same keyring and the same record schema, which is the way back when the object or the Cloudflare account is gone; it cannot repair a deployment in use. A backup travels whole in one request, so a directory larger than about 1 MB is refused when exported. What one person may add is bounded for that: the keys of a project, and the size of an account's connections together. `GET /v1/backup/size`, with the key of a project the operator made, says how many of the bytes it may have it takes, and the canary reads it.

Delete an exported backup at most 30 days after it was made. People who delete their account are promised that the last copy is gone within 30 days, and nothing deletes a file you keep.

## Signals

Every hour the `Platform canary` workflow has an agent run through the production run API, with the `canary` project's key (`PLATFORM_CANARY_KEY`), call a tool and answer it, ask the guide agent of Robota Front Desk a question as a visitor does, and check the assistant's health and overdue reminders. A failure of these checks, or a run that waits more than a minute for an executor, comments on the incidents issue (`PLATFORM_INCIDENTS_ISSUE`) with its reason and fails the workflow. A spent budget or a refused key at the model provider is named first, since only the owner can end it. So is Front Desk being paused, when nobody gets an answer there. It also reads how much of its room a backup takes. Two things are told once a day and fail nothing: Front Desk having used up its whole day, and a backup that takes 80 % of its room or more. A guide agent or a visitor out of room is only logged.

Once a minute the cron sweep logs a `platform.sweep` line, but only when it redispatched, interrupted, expired, abandoned, delivered or dropped anything. A restore logs a `platform.restore` line. Once an hour it logs a `platform.data` line with the data object's database size. Read both in the Worker's observability logs.

### Verify a monthly estimate

Treat [the checked-in USD schedule](../src/supply-rates.json) as the single pricing input. Service
rates are in dollars. Funding, caps and rounded statement totals use integer US cents. Divide exact
`PicoUsd` strings by 1,000,000,000,000 for dollars. Provider costs in `chargeMicroUsd` are independent.
The release check compares the entire public schedule to the file and reads the delivery project's gross quote
without an account session. The recurring canary makes no additional requests. During delivery,
the script sets `CAPACITY_CHECK_PROJECT` to the public ID of the delivery project. Only that project's
bearer authorization on the machine host can trigger `POST /readyz/capacity`. Both reserved instances
must answer an internal health request without any forwarded credentials. They sleep again when idle.
A passing probe verifies startup and reachability. It cannot establish sustained model throughput.

Only an isolated rehearsal may seed a synthetic prepaid receipt. The trusted host uses one storage
transaction and `Settlement` for a verified credit or refund, or to resolve a held operation with
confirmed evidence. An operation is scoped to account, project and run ID. The host reserves before
each outside step. Reconcile the exact amount with `settle`, release unsupported work with `release`
and correct a posted operation once with `reverse`. Never refill a hold from an estimate. The public API
has no receipt, enrollment or charging command. The directory backup omits settlement and event data.
Preserve the whole data store for recovery. Moving to this schema requires a compatible forward repair.

Before any future collection, verify supplier capacity and the tax, receipt and refund process, obtain
separate approval, give at least 30 days of notice and obtain affirmative account consent for a new
version starting at a UTC month boundary. A simulation cap conveys no consent. Do not reuse trial
records as opening balances. The published charge date remains null.
