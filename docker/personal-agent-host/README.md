# Personal-agent host

One server, many people: each account gets its own isolated personal agent, published only at its own
HTTPS address (`https://<id>.<your domain>`). A control plane adds, suspends, resumes and deletes accounts;
a reverse proxy publishes them. The single-account bundle in [`../personal-agent/`](../personal-agent/)
is what each account runs.

```
 visitor ──HTTPS──▶ proxy (host network, ports 80/443 only)
                      │  one site per account, certificate per hostname
                      ▼
                    account unit (a VM of its own, or a container for trusted accounts;
                                  a private network, no way out to your network)
                    ▲
 operator ──▶ personal-agent-host CLI ──▶ control plane (no network; engine socket + state directory)
```

## Who this is for, and what it trusts

- **Two backends; a host runs one.** With the **vm backend** every account runs in a virtual machine of its own,
  with its own guest kernel, through a VM runtime under the same container engine ([The vm backend](#the-vm-backend)).
  With the **container backend** units share this server's kernel, and a kernel or engine flaw would be a flaw in
  every account and in the host: use it for trusted accounts only. In both, disk is not limited per account.
- **Root on this server can see every account's model key.** The control plane keeps each key in an
  owner-only file and hands it to the account's unit when the unit starts, as an environment variable. Anyone
  with root, the engine socket or the Docker group can read it (`docker inspect`, the state directory). There
  is no encryption at rest: the key to decrypt it would sit beside the file.
- **The control plane is as powerful as root.** It holds the engine socket, so it is kept small: no network,
  a read-only root filesystem, no capabilities, no dependencies, and only two mounts.
- Each unit runs with no capabilities, a read-only root, memory, CPU and process limits, and a firewall
  that stops it reaching other accounts, this server, private networks and the metadata address. The firewall
  (an nftables table) is applied before any unit starts, and no unit is started without it. If it is later removed
  or changed, the control plane reapplies it, or stops every unit if it cannot, until the next reconcile pass: normally within one interval (30 s by default) after the previous pass, and longer while a backup, restore or upgrade holds the control plane, which `health` also waits behind; see the residual risk under Isolation claims.

## Before you start

- A Debian-family server (Debian, Ubuntu) with a container engine (Docker, API 1.41 or newer), Docker
  Compose v2 and the `nf_tables` kernel module. The installer checks all three and stops if one is missing.
- A domain. For direct public HTTPS, point a wildcard record (`*.agents.example.com`) at the server,
  or add a DNS record per account. Open ports 80 and 443 for certificate issuance and traffic, and
  supply an email address for certificate notices. For a same-host reverse proxy or tunnel, see
  [Bind Caddy to loopback](#bind-caddy-to-loopback).
- Root on the server.
- For the vm backend: KVM (`/dev/kvm`; bare metal, or a cloud VM with nested virtualization) and a VM runtime the
  engine can start, below.

## The vm backend

Each unit is the same image, network, volume and firewall as in the container backend; a hardware-virtualized OCI
runtime boots a small guest kernel for it. It was verified with Kata Containers 4.4.0 on Docker 28. Install the
runtime once, as root, from the project's release page (pick the current release and your architecture):

```sh
curl -fsSLO https://github.com/kata-containers/kata-containers/releases/download/4.4.0/kata-static-4.4.0-amd64.tar.zst
tar --zstd -xf kata-static-4.4.0-amd64.tar.zst -C /
ln -sf /opt/kata/runtime-rs/bin/containerd-shim-kata-v2 /usr/local/bin/containerd-shim-kata-v2
docker run --rm --runtime io.containerd.kata.v2 alpine cat /proc/sys/kernel/osrelease   # not `uname -r` of the host
```

Then install with `PERSONAL_AGENT_HOST_VM_RUNTIME=io.containerd.kata.v2`. The control plane counts its guard as
verified only after a unit started under that runtime reports a kernel other than this server's, so a missing or
broken runtime shows in `status` and no unit starts. A guest cannot reach the engine's own resolver, so the host
writes the resolvers the firewall allows to a read-only file each unit reads when it starts. An account's memory
and CPU limits size its guest. The runtime does not apply the account's process limit: it caps every guest at a number that grows with its memory (605 processes for 512 MB and 2416 for 2 GB with Kata 4.4.0), so a fork bomb stays inside that guest but the `--pids` value has no effect, and an out-of-memory kill inside a guest is not reported to the engine.

## Install

On the server, from a checkout of this repository (or after `curl -fsSLO` of `install.sh` from `main`):

```sh
sudo sh docker/personal-agent-host/install.sh
```

It asks for the domain and the email (or take them from `PERSONAL_AGENT_HOST_BASE_DOMAIN` and
`PERSONAL_AGENT_HOST_TLS`), uses the vm backend when `PERSONAL_AGENT_HOST_VM_RUNTIME` names a runtime and otherwise
asks you to confirm the container backend's trust statement above, creates `/var/lib/personal-agent-host`
owner-only, builds the images (the first build takes several minutes), starts the control plane and the proxy,
and installs `/usr/local/bin/personal-agent-host`. Run it again at any time: it keeps your settings and accounts.
`sh install.sh --dry-run` checks the prerequisites and prints the plan without changing anything.

It never asks for a model key. Keys go to the CLI, below.

Without the installer, the same bundle is `docker compose`: copy `example.env` to `.env`, create the state
directory and its `proxy` subdirectory with mode 700, then `docker compose --profile build build` and
`docker compose up -d`.

## Accounts

Run these as root (the CLI reaches the control plane through the container engine).

```sh
# Add: the model key is asked for without echo, or piped in on stdin. It is never an argument.
sudo personal-agent-host add alice --provider openai --model <model> --base-url <provider url>
printf '%s' "$KEY" | sudo personal-agent-host add bob --provider openai --model <model>

sudo personal-agent-host list                 # accounts and their state
sudo personal-agent-host show alice
sudo personal-agent-host access-code alice    # the code alice enters at https://alice.<domain>
sudo personal-agent-host suspend alice        # stops the unit, keeps its data; the address answers 503
sudo personal-agent-host resume alice
sudo personal-agent-host upgrade alice        # or --all: moves to the rebuilt unit image, see Operations
sudo personal-agent-host delete alice         # asks you to type the id back; removes the unit, data and key
sudo personal-agent-host status               # engine, guard, proxy, each unit's state and the reconcile loop's last restart
sudo personal-agent-host health               # exit 0 only when everything is fine; see Operations
```

`add` takes `--memory-mb`, `--cpus` and `--pids` for one account's limits and `--key-source operator|none`
for an account that should not hold a key of its own. Exit codes: 0 done, 1 failed, 2 usage, 3 refused,
4 no such account, 5 control plane not reachable, 6 `health` found a problem. `--json` prints a machine-readable
result.

A deleted account's name stops being served and fails the TLS handshake. A suspended account keeps its site and
certificate and answers 503.

## Provision from another service

Run the provisioning worker on the Robota host with access to
`/var/lib/personal-agent-host/run/admin.sock` (`run/admin.sock` under a custom state directory).
The socket grants operator authority over every account. The service authenticates the person,
looks up their account mapping and sends the request from its trusted worker. Use an opaque account
ID that you reserve and store before the first request. IDs appear in public hostnames and consist
of 1–31 lowercase letters, digits and hyphens. They start with a letter and end with a letter or digit.

```sh
sudo curl --silent --show-error --fail-with-body \
  --unix-socket /var/lib/personal-agent-host/run/admin.sock \
  --request PUT --header 'Content-Type: application/json' --data-binary @- \
  http://localhost/v1/accounts/agent-alice < account-request.json
```

The worker sends `provider` (`type`, `model`, optional `baseUrl`) and `keySource` (`account`,
`operator` or `none`). It may also set `backend` and `limits` (`memoryMb`, `cpus`, `pids`). For
`keySource: "account"`, supply the `apiKey` when creating the account. Send the JSON from memory or
standard input and keep it out of logs. If you use a file as in the example, create it with mode
`0600` before writing the key. An `operator` key requires a configured host key and `none` requires
a provider that can run without one.

`PUT /v1/accounts/<id>` returns HTTP `200` and `{"result": {...}}` with the account's `id`, `url`,
`state`, `runtime` and effective settings on both creation and replay. Retry the same request for
that ID when the outcome is unknown. The provider, key source and any explicitly supplied backend
and limits must match for an existing account. A mismatch returns HTTP `409` with `error.code`
`conflict`. An incomplete operation returns `409` with `error.code` `busy`. The key is used only
for creation and an existing account retains its credentials, volume and lifecycle state. In
particular, a suspended account stays suspended until the service explicitly resumes it. For an
active account, use its `runtime` to check availability before handing off the URL.

| Request                                                                  | Service use                                                                                                       |
| ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| `GET /v1/accounts/<id>`                                                  | Read the current state, URL, account creation time and provider revision. A missing account returns `404`.        |
| `PUT /v1/accounts/<id>/provider`                                         | Change the existing space's provider or model. See [Changing a provider or model](#changing-a-provider-or-model). |
| `PUT` or `GET /v1/accounts/<id>/provider-operations/<uuid>`              | Prepare or read a durable model change. See [Durable model changes](#durable-model-changes).                      |
| `POST /v1/accounts/<id>/provider-operations/<uuid>/drain`                | Close the unit to new work and learn whether it is idle; repeat until `idle`, then execute.                       |
| `POST /v1/accounts/<id>/provider-operations/<uuid>/execute` or `/cancel` | Execute or cancel a durable model change. Bound cancellation can record the outcome before preparation arrives.   |
| `POST /v1/accounts/<id>/access-code`                                     | Get `result.code` for the authenticated owner. Keep the code out of URLs and logs.                                |
| `POST /v1/accounts/<id>/suspend` or `/resume`                            | Stop a unit while retaining its volume, or bring it back.                                                         |
| `POST /v1/accounts/<id>/delete`                                          | Permanently remove the account and its data with `{"confirmation":"<id>"}`.                                       |

Use account IDs for retries within the same account lifetime. After a permanent deletion, retire the
ID and any jobs that still refer to it before assigning a new ID to that person.

## Testing with a local certificate authority

Set `PERSONAL_AGENT_HOST_TLS=internal` and the proxy issues certificates from its own CA, so no public DNS or
ports 80 and 443 are needed. Use `PERSONAL_AGENT_HOST_HTTP_PORT` and `PERSONAL_AGENT_HOST_HTTPS_PORT` when
those ports are taken, and put the names in `/etc/hosts` (or use `--resolve`). The CA certificate:

```sh
sudo docker exec personal-agent-host-proxy cat /data/caddy/pki/authorities/local/root.crt > local-ca.crt
curl --cacert local-ca.crt --resolve alice.agents.example.test:8443:127.0.0.1 https://alice.agents.example.test:8443/
```

With `internal`, clients must trust the local CA. For a public service with same-host ingress,
keep this trust between the ingress and Caddy and serve browser traffic with a publicly trusted
certificate.

## Bind Caddy to loopback

Set `PERSONAL_AGENT_HOST_PROXY_BIND=127.0.0.1` when a reverse proxy or tunnel on the same host opens
connections to Caddy. Leave the setting unset or empty for direct public ingress. In loopback mode
the kernel limits HTTPS and the HTTP 308 redirect to `127.0.0.1` even if the host firewall rules are
removed. An empty host opens neither listener. The network guard still protects account units and
their egress.

Use `PERSONAL_AGENT_HOST_TLS=internal`. Configure the ingress to trust Caddy's local CA and send
the account hostname in both TLS SNI and the HTTP `Host` header. Forward WebSocket upgrades to the
same origin. A process outside the Docker engine host's network namespace needs a same-host ingress
to reach the loopback listener.

For an existing install, stop the control plane and proxy before replacing the bundle files. Keep
the existing `.env`, state path, project name, and named volumes. Set both variables in the existing
`.env`, then start the proxy before the control plane.

```sh
docker compose stop control-plane proxy
# Install the matching bundle files and set the variables in the existing .env here.
docker compose config --quiet
docker compose up -d proxy
docker compose up -d control-plane
sudo personal-agent-host health --json
```

Caddy keeps the last accepted loopback configuration separately from the public configuration,
and keeps its certificate storage. From the engine host, check the configured listeners with
`ss -lntu` and verify HTTPS and WebSocket access through the ingress. A probe to the engine host's
non-loopback address on the configured origin ports must fail. Repeat the checks after each service
restarts before returning traffic to the ingress.

Keep loopback mode active while rolling back an account image. An older control plane that predates
this option can send Caddy a wildcard listener. Keep Caddy stopped if you need to run such an image.

## Checking the isolation: the acceptance script

`acceptance.mjs` proves the isolation claims above on a real engine. It installs this bundle with `install.sh`
in local-CA mode (ports 18080 and 18443, a state directory and a base domain of its own), adds accounts with
fake keys, and runs every probe from inside the engine's network: from a unit, from the proxy's host network, from
an unguarded container. It then rebuilds the unit image and exercises upgrade (with a forced rollback), backup and
restore (with a tampered archive) and health. It prints one `PASS`, `FAIL` or `SKIP` line per check and exits non-zero on any `FAIL`,
then removes everything it made, also when a check fails (containers, volumes, networks, the firewall table, the
state directory, the metadata address it adds to the loopback device; the images it builds and the engine's
references to them are removed and the `personal-agent:local` tag is put back; the base images stay). Every negative check has a control that proves the probe could have succeeded.

```sh
node docker/personal-agent-host/acceptance.mjs          # add --keep to leave the install up for a look
ACCEPTANCE_VM_RUNTIME=io.containerd.kata.v2 node docker/personal-agent-host/acceptance.mjs   # the vm backend
ACCEPTANCE_ONLY=live-change node docker/personal-agent-host/acceptance.mjs   # the install and one live-change section
```

The live model change has two sections of its own, in `acceptance-live-change.mjs` (`ACCEPTANCE_ONLY=live-change` and
`ACCEPTANCE_ONLY=upgrade` run one alone after the same install; its header lists the scenarios). `live-change` holds the
idle, busy, failed-candidate and killed-host runs, a same-user attacker inside the real unit and a unit started from
an ordinary Node; `upgrade` builds the host and unit images of the host build just before the drain work from its
commit (named in the script, and overridden with `ACCEPTANCE_BASELINE_COMMIT`; either needs that commit in the
checkout) and moves an account from that host to the current one and back. On the container backend with root, the attacker section sets `kernel.yama.ptrace_scope` to 0
for its run and puts it back, because the control for ptrace must be allowed before a refusal of the agent counts.

It needs a Linux engine (a desktop's Linux VM does), API 1.41 or newer, cgroup v2, `nf_tables`, outbound internet for
one DNS lookup and one HTTPS fetch, and free ports 18080 and 18443 (`ACCEPTANCE_HTTP_PORT` and
`ACCEPTANCE_HTTPS_PORT` change them). It stops at once if another install is on that engine. The first run builds
the images, so allow a quarter of an hour. No real model key or credential is used: each account gets a random fake
key and the model is a local stand-in on an engine network of its own at a public-looking documentation address, so
units reach it through the path the firewall allows for any public address and nothing is loosened for it. An
engine that isolates its bridges from each other (Docker 28 does; Docker 29 does not) keeps even an unguarded
container from the stand-in, and the model-turn check is then skipped with that reason. A server whose gateway answers
nothing, as cloud routers do, skips the gateway check the same way: no control can show that block there.

It is not part of CI (a heavy image and a privileged firewall helper); record each run on the pull request that
changes isolation. A desktop VM is not a server: the run on a real server stays a separate step. The checks are
listed by claim in [Isolation claims](#isolation-claims).

## Operations

### Reboot

Units have no restart policy and are not services in the compose file. After a reboot the control plane starts,
applies and verifies the firewall, then starts each account that should run. If the firewall cannot be verified,
nothing runs.

### Upgrading an account

An account runs the image id recorded for it (`show` prints it in short form), not the `personal-agent:local`
tag, so rebuilding the tag changes nothing by itself. Rebuild the unit image
(`docker compose --profile build build unit-image` in the bundle directory, or the installer below), then
`sudo personal-agent-host upgrade --all` (or `upgrade <id>`). Each active account in turn is stopped and started
from the new image, and the new image is recorded only once its unit answers healthy. If it does not, the
previous image is started again, the command fails with the reason and the account stays on the previous image;
`--all` then stops at that account and lists which accounts moved, were skipped or failed. A suspended account is
refused ("resume first") and `--all` lists it as skipped. An account already on the new image is left alone.
State, key and access code are untouched; each upgrade is a short restart of that account.

The control plane keeps each recorded image alive with an engine reference named `pah-<install id>-images:<id>`
and removes it once no account is recorded on that image, so moving the `personal-agent:local` tag or pruning
dangling images does not take an account's image away.

### Changing a provider or model

A live change needs no build on the server: images built elsewhere are loaded, the control plane is recreated
from them, each account is moved onto the new unit image, and then models are changed with `set-provider`. The
steps run in this order because each one makes the next possible.

**1. Load the archives.** A build of one commit leaves three archives named for the commit and the platform: the
unit image (`personal-agent-unit-<commit>-linux-amd64.tar.gz`), the control plane's
(`personal-agent-host-<commit>-linux-amd64.tar.gz`) and the firewall helper's
(`personal-agent-host-guard-<commit>-linux-amd64.tar.gz`), together with each file's sha256 and image id. Copy
them to the server, compare the checksums, load them and compare the image ids:

```sh
sha256sum personal-agent-*-linux-amd64.tar.gz
for archive in personal-agent-*-linux-amd64.tar.gz; do sudo docker load -i "$archive"; done
sudo docker image inspect --format '{{.Id}}  {{index .RepoTags 0}}' \
  personal-agent:local personal-agent-host:local personal-agent-host-guard:local
```

Loading moves the three tags the compose file names and starts nothing; running units keep the image recorded for
them. The proxy image is public and pinned by digest in the compose file, so `docker compose` pulls it when the
server does not have it.

**2. Recreate the control plane.** Bring the bundle's own files to the commit of the archives, take a stopped-host
backup of the state directory (credential material: keep it owner-only), and start the control plane from the
loaded image without building:

```sh
cd /opt/robota/docker/personal-agent-host
sudo git -C /opt/robota fetch origin && sudo git -C /opt/robota checkout --detach <commit>
sudo docker compose stop control-plane
sudo cp -a /var/lib/personal-agent-host /var/lib/personal-agent-host.before-<commit>
sudo docker compose up -d --no-build --force-recreate control-plane
sudo personal-agent-host status        # the guard is verified and the routes are current
```

Units keep running while the control plane is down. The new control plane reads the store the old one wrote and
adopts every running unit as it is, without replacing one. A unit it did not start has no generation of its own,
so a live change of its model is refused with `unit-unsupported` ("started before this host could drain it")
and nothing is stopped; the next step cures that.

**3. Move each account onto the new unit image.**

```sh
sudo personal-agent-host upgrade --all
```

Each active account is restarted on the loaded image under this host's signing key and a generation of its own
(see [Upgrading an account](#upgrading-an-account) for what stays and what happens if the new unit is not
healthy). A suspended account is skipped: resume it during a maintenance window, upgrade it, then suspend it.
An account that already runs the loaded image but was started before this control plane (by an older host, or
under another signing key, which a restore of the host state from before `maintenance-key.json` existed leaves
behind) needs only `suspend` and `resume`. An account on an image older than the live change cannot be cured
that way: that image never listens for the host, so after a suspend and resume its unit answers nothing, the
change fails without touching it (exit 1, "did not answer the drain request") and only `upgrade` helps.

**4. Change a model.** The change is live: the host does not stop a running unit under its conversations. It
asks the unit to close to new work and to finish what it has already admitted (model turns of every origin,
requests that change state, connector syncs and consent flows), and only a unit that proves itself idle stops
itself and exits. A unit with work in flight is left running and untouched, so a change that cannot start costs
nothing. A turn waiting for its owner's approval keeps the unit busy until the owner or an operator resolves it.
Once the unit has stopped, the host runs a streaming inference check in a disposable container on the account
network. The check uses a fixed prompt and has no access to the live account volume. For a suspended account
already on the new unit image, the host tests the candidate without starting its agent and leaves the account
suspended.

```sh
sudo personal-agent-host set-provider alice --model <model>
sudo personal-agent-host set-provider alice --provider openai --model <model> \
  --base-url https://model.example.com/v1 --replace-key
```

Changing just the model keeps the saved provider, endpoint and key, and waits for the unit to settle:
`--wait <seconds>` (default 300, `0` to try once) bounds that wait, and the command asks the unit again every
five seconds while it is busy. A change of anything else (the provider type, the endpoint or a replacement
key) asks once. Interrupting the command while it waits (SIGINT or SIGTERM) cancels the change, which reopens
the unit, and exits 130 or 143; once the host has begun the change it is not cancelled. Use
`--default-base-url` to clear a custom endpoint. When changing the provider type or
endpoint of a keyed account, supply a new account key on stdin or at the hidden prompt. The host keeps the
old key bound to the old endpoint. Use HTTPS when carrying credentials to a remote endpoint.

Automation first reads `GET /v1/accounts/<id>`, then sends a JSON `PUT` to
`/v1/accounts/<id>/provider` on the same operator socket. Send the returned `providerRevision` as
`expectedRevision` (`null` for an account with no provider change yet). Supply the full provider
profile and optionally `apiKey` for a replacement key. For example, a model-only change with the
default endpoint can use the following body on its first change:

```json
{
  "expectedRevision": null,
  "provider": { "type": "openai", "model": "your-model" }
}
```

If the existing OpenAI-compatible HTTPS relay authorizes normal requests only while the account is
active, issue a separate one-use relay credential and add it to the JSON request as `probeApiKey`.
The host uses it only for the isolated check. The normal agent keeps its separate account key, or
the replacement account key you supplied. Use the account's existing HTTPS endpoint. Keep the probe
credential out of logs and send it only through the operator socket. No CLI flag accepts it.

The relay should mint the grant for the authorized account, normal credential version, target model,
API surface and fixed `Reply OK.` streaming probe. Give it a short expiry and consume it once while
retaining the normal quota policy. The probe's authorization path must avoid querying the host's
admin socket during the change, because the host is waiting for the probe. A committed replay does
not call the provider. After a failed or interrupted change, read the current revision and get a
fresh grant if the change still needs to run. Without `probeApiKey`, the probe uses the account's
normal model configuration and credentials.

The API returns `200` with the recorded account when the inference check and commit finish, and the
unit is healthy if the account is active. Four refusals say that the unit was not touched, each with an
`error.code` that says why and a CLI exit code. The host never falls back to stopping a unit that refused.

| `error.code`       | HTTP  | CLI exit | Cause                                                                                                                                                                                              | What to do                                                                                                                          |
| ------------------ | ----- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `unit-busy`        | `409` | 7        | The unit still has work in flight. Nothing changed and it is open to new work again.                                                                                                               | Retry when the work has settled, or raise `--wait`.                                                                                 |
| `unit-unsupported` | `422` | 8        | The unit's image, or the way it runs, does not allow live changes: it was started before this host could drain it (no generation), or it is not the protected agent. Retrying alone will not help. | `upgrade` the account to the current image; a unit of the current image started by an older host needs only `suspend` and `resume`. |
| `unit-conflict`    | `409` | 9        | Another change, or an earlier interrupted one, holds the unit, or took it before the stop arrived. Nothing was stopped and the unit runs on.                                                       | Wait up to two minutes for the lease to end (or cancel the other operation), then retry.                                            |
| `unit-denied`      | `422` | 9        | The unit rejected the request: another signing key or generation, or host and unit clocks differ.                                                                                                  | Suspend and resume the account so it starts under the current key; check the host clock.                                            |

A unit that could not finish stopping after it had closed its listeners says so and ends. That is no
refusal: the host waits for it to be gone, starts the previous configuration again, and the change fails with
`runtime-failed` and a message that names what happened.

An exact retry that already matches the stored configuration returns the current revision. A different
request with a stale revision returns `409`; reread the account before deciding what to do. Any route
reload failure after commit is repaired by reconciliation. Use `GET` and host `health` to confirm
readiness before announcing the change. If inference fails, the previous provider is restored. A
running account has a short interruption. The account ID, hostname, state volume, conversations,
access code and connector settings stay in place. The account UI shows its running host-managed model.

Use the same intended provider settings in the service that creates new accounts. Its existing-account
provisioning replay must use that account's recorded profile and key source after a change. The
`/v1/accounts/<id>` creation endpoint does not modify an existing configuration.

A unit that answers nothing (an image from before the live change, even after a suspend and resume) is not one
of the four: the change fails with exit 1 and "did not answer the drain request", the unit is not touched, and
`upgrade` is what it needs.

**Rolling back.** A model is rolled back by changing it again: `set-provider <id> --model <previous>` is a
change like any other, with the same drain and the same inference check. A change that fails after the unit
stopped (the candidate fails its inference check, or the unit's stop fails) leaves the previous configuration
running again: the receipt says `rolled_back` and the unit is started from the recorded configuration; a unit
whose stop fails after it closed its listeners ends with exit status 1 and is restarted the same way. If the host
itself stops in the middle, it finishes the operation when it starts again and arrives at the same single
outcome with the previous unit running. A host is rolled back by loading the archives of the previous build as in
step 1 and recreating the control plane from them as in step 2. The previous build reads the store as it is
(live changes changed no store format) and leaves a running unit as it is, but a unit it starts has no
generation, so the current host refuses a live change of it until `suspend` and `resume` (see step 3). The first
provider change on a host that predates the account-store format 4 enables it, and older control planes refuse
that format: restore the matching stopped-host backup of step 2 to run older host software, without editing the
store version by hand. The unit state volumes are separate from the host-state backup.

### Durable model changes

Use a receipt when the platform pauses access while changing an account's model. This API runs on
the same root-local admin socket and uses the account's existing provider endpoint and account key.
Authenticate the owner in the platform, check the requested model against the platform's model
allowlist, and persist a new lowercase UUID v4 for that account before making the request. Read
`result.createdAt` and `result.providerRevision` from `GET /v1/accounts/<id>`. Store them with the
UUID and model. Pass `createdAt` as `accountCreatedAt` on prepare and cancel so late requests stay
bound to the same account lifetime. Pass `null` as `expectedRevision` when the account has no
provider revision.

| Request under `/v1/accounts/<id>/provider-operations/<uuid>`                                                | Behavior                                                                                                                                                                                                                           |
| ----------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PUT` with `{"model":"target-model","expectedRevision":null,"accountCreatedAt":"2026-01-01T00:00:00.000Z"}` | Reserve that exact model for the account lifetime and provider revision. Repeating the same intent returns the stored operation. Existing callers may omit `accountCreatedAt`.                                                     |
| `POST …/drain` with no body                                                                                 | Close the unit to new work for two minutes and answer `idle` or `busy`. Repeating it renews the two minutes. Poll every few seconds until `idle`; each call is short because the waiting happens in the unit.                      |
| `POST …/execute` with optional `{"probeApiKey":"…"}`                                                        | Execute the reserved operation. Supply a one-use credential when the existing OpenAI-compatible HTTPS relay requires it. The credential goes only to the isolated inference check.                                                 |
| `GET`                                                                                                       | Read that operation's persisted state, including after a host restart.                                                                                                                                                             |
| `POST …/cancel` with the same `model`, `expectedRevision` and `accountCreatedAt`                            | Cancel a prepared operation or record cancellation before prepare arrives. Omitting the body or sending `{}` uses the existing behavior and requires an operation to be present. An object with any fields must include all three. |

Drain, then execute. Execute proves the unit idle again before it writes anything, so a unit that has work in
flight answers `409` with `unit-busy` and the operation stays `prepared`; drain again, or cancel it to reopen the
unit now. A unit that turns the request down answers with `unit-unsupported`, `unit-conflict` or `unit-denied`
(see [Changing a provider or model](#changing-a-provider-or-model)). If the unit answers busy or conflict to
the final stop, execute returns a `rolled_back` receipt and the unit is open again. A unit whose stop fails
after it closed its listeners says so and ends; execute returns the same receipt once the host has started it
again from the recorded configuration. For a failed stop, check the `unit-stop` entry in the host's
`audit.log`. Its reason identifies the failed step when the unit reports one. Older units report only that
the stop failed. The unit's error message stays out of the host log.

When a bound cancel arrives first, the host checks the current account lifetime and provider revision,
then records `cancelled` in one durable write. A late prepare with the same intent and a late execute
for that UUID only read the receipt and return it with HTTP `200`. A request that conflicts with an
intent stored for this account lifetime returns `409`. If a receipt is already terminal, a matching
cancel returns its actual stored outcome. Without a matching receipt for the same account lifetime,
a missing account, a replaced account or a stale provider revision leaves the result unconfirmed.

A `committed` receipt records the resulting revision and whether the model changed. A `rolled_back`
receipt means the previous configuration and lifecycle state were restored. A `cancelled` receipt
means the operation ended before the change executed. A `prepared`, `running` or `recovery_required`
receipt still needs resolution. HTTP `404` after a timeout can mean the prepare request has yet to
arrive. Keep access paused until a successful response returns a terminal receipt matching the
account ID, UUID, account creation time, expected revision and target model in the platform's record.

After a lost response, read or retry the same UUID. Terminal operations return their saved result
without another provider call. After an interruption the host restores the previous configuration
before it publishes a rollback receipt. Use a new UUID for a fresh attempt after cancellation or
rollback, and use a fresh probe credential if one is required. To reopen access after a committed
model change, also verify the account is healthy before handing its URL back to the owner.

The first prepare or bound cancel can enable the same version 4 store format. Keep a stopped-host
backup before the first operation. Hosts that predate version 4 require a matching older backup to
start. If reverting to an earlier version 4 host, finish pending jobs and pause bound model changes
before switching. The earlier host can read final receipts but may discard the optional timestamp
that prevents an account creation time from being reused when the server clock moves backward.
Preserve the account volume and secrets separately from the operation ID you store in the platform's
own job record.

### Upgrading the host

Run the installer again (`sudo sh docker/personal-agent-host/install.sh` from the updated checkout). It rebuilds
the images, restarts the control plane and proxy and keeps your settings and accounts; units keep running and keep
the image they were recorded with until you `upgrade` them. To move a host that holds accounts onto images built
elsewhere, without a build on the server, follow steps 1 to 3 of
[Changing a provider or model](#changing-a-provider-or-model). A host installed before accounts recorded image ids
has a version 1 store, which the control plane refuses by design: delete its accounts and add them again after
the re-run.

### Backup and restore

`sudo personal-agent-host backup <id> > alice.tar` writes a consistent copy of one account's state to a file;
`sudo personal-agent-host restore <id> < alice.tar` replaces the state with it. Both refuse a terminal (redirect a
file), also through the installed wrapper when only the output is a terminal. The unit is stopped for a moment (a
suspended account stays suspended), the state is read or replaced through the engine, and an account that was
running is started again from its recorded image, guard first and health checked.

- **Keep the file like a secret** (`chmod 600`). It holds the account's **access code and connector tokens**, but
  not the model key, which a backup never contains.
- **Restore targets an existing account and keeps that account's stored key.** To restore onto a new account,
  `add` it first (the key comes from stdin as usual), then `restore <new id> --from-other-account < alice.tar`;
  without the flag a backup of another account is refused.
- **A restore proves the whole archive first** (relative paths only, no `..`, no links that leave the state, no
  devices, a size limit, the content hash) and refuses a damaged or tampered one before anything is touched. It
  then copies today's state aside and puts it back if the restore or the restart fails.
- **Disk.** An archive waits in a private `spool/` directory under the state directory while it is checked, and a
  restore also keeps today's state there, so keep about twice the limit free
  (`PERSONAL_AGENT_HOST_BACKUP_MAX_BYTES`, default 1 GiB).
- **If the control plane stops during a restore, run the same restore again.** The copy of the previous state is
  cleared when the control plane starts, so a restore cut off half-way is repeated from the archive, not undone
  from that copy.
- **A unit that will not start cannot be backed up while it runs**, because a backup starts the unit again and a
  failed start discards the copy. Suspend the account first (`suspend <id>`), take the backup, then `resume`.

### Health monitoring

`sudo personal-agent-host health` exits 0 only when the guard is verified, the routes are current and every
active account's unit is running, healthy and on the image it is recorded to run. Otherwise it exits 6 and prints
one line per problem (`--json` gives the same as a structured list); exit 5 means the control plane itself is not
reachable (through the installed wrapper a stopped control plane is docker's own non-zero code instead, so alert on
any non-zero). It repairs nothing, not even the guard: it only verifies it, so a guard that went missing is
reported until the reconcile loop reapplies it. The loop does the repair, and `status` shows what it did (each unit's
last restart and any backoff while restarts fail). A suspended account is not a problem. The command waits its
turn behind a running upgrade or backup, and each call adds one line to the audit log.

```sh
$ sudo personal-agent-host health; echo "exit $?"
healthy: the guard is verified, the routes are current, 2 active accounts running and healthy
exit 0
$ sudo personal-agent-host health; echo "exit $?"
alice: the unit is exited but the account is active
exit 6
```

From cron, every five minutes, writing a problem to the system log (cron mails any output instead if you drop
the `logger`):

```
*/5 * * * * root out=$(/usr/local/bin/personal-agent-host health 2>&1) || echo "$out" | logger -t personal-agent-host -p daemon.err
```

Or as a systemd timer, where a failing run shows in `systemctl --failed` and the journal and can trigger an
`OnFailure=` unit that sends the alert:

```ini
# /etc/systemd/system/personal-agent-host-health.service
[Unit]
Description=Personal-agent host health check

[Service]
Type=oneshot
ExecStart=/usr/local/bin/personal-agent-host health

# /etc/systemd/system/personal-agent-host-health.timer
[Unit]
Description=Check the personal-agent host every five minutes

[Timer]
OnBootSec=5min
OnUnitActiveSec=5min

[Install]
WantedBy=timers.target
```

Enable it with `systemctl enable --now personal-agent-host-health.timer`.

### Logs and the audit log

- **The control plane and the proxy:** `docker compose -f docker/personal-agent-host/compose.yaml logs control-plane proxy`.
- **A unit:** `docker logs <unit>`, readable by root only. Its access code appears there too.
- **The audit log** is `audit.log` in the state directory, one JSON line per command with the time, the actor
  (`operator`, `reconcile`, `startup`), the command, the account, the result (`ok`, `refused`, `failed`,
  `recovered`) and the reason; never a key. A request rejected before it became a command is there too, without its
  body. `sudo tail -n 20 /var/lib/personal-agent-host/audit.log`. An entry the log could not take waits in
  `audit.log.held` beside it and is written, in order, by the next write that succeeds or the next start.

### Removing it

Delete every account first (`delete`), then `docker compose down` in the bundle directory, and remove
`/var/lib/personal-agent-host`, the compose volumes, `/usr/local/bin/personal-agent-host` and the firewall table
the host leaves behind (`nft delete table inet pah_<install id>`; `nft list tables` shows it).

## Isolation claims

What this host promises, how it is done, which acceptance check proves it (by the name `acceptance.mjs` prints),
and what remains true even so. A claim is only as good as its check: every negative check there has a control that
proves the probe could have succeeded. The checks ran on a local engine; the run on a real server is a separate
step.

| Claim                                                                                                                                                                                                                                                                                                                  | Mechanism                                                                                                                                                                                                                                                                                         | Acceptance check                                                                                                                                                                                                                                                  |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| An account cannot reach another account.                                                                                                                                                                                                                                                                               | A network of its own per account, traffic between containers off, and an nftables rule that drops account-to-account packets.                                                                                                                                                                     | `isolation: account A cannot reach account B, nor B reach A`                                                                                                                                                                                                      |
| An account cannot reach this server, its private networks or metadata at the network layer.                                                                                                                                                                                                                            | The nftables table drops new connections from every unit bridge to the host, the proxy ports, private, link-local, carrier-grade NAT and reserved ranges, the metadata address and a cloud provider's host-agent address (168.63.129.16), and all IPv6.                                           | `isolation: A cannot reach any address of the engine host`; `…the proxy ports…`; `…the metadata address…`; `…the desktop host through the VM gateway…`. The probes are TCP, plus UDP for DNS; the rule-evaluation tests cover the rest of UDP and IPv6.           |
| Plain DNS goes only to this server's resolvers.                                                                                                                                                                                                                                                                        | Port 53 (TCP and UDP) is allowed only to the discovered resolvers, and port 853 to none. DNS over HTTPS, or DNS on any other port, to a public address is not stopped, because public egress is open.                                                                                             | `isolation: plain DNS from A (port 53, TCP and UDP) goes only to the engine host resolvers; DNS over HTTPS and other ports to public addresses are not stopped`; the control: `isolation: A resolves a name and fetches one HTTPS page`                           |
| No unit is started without the guard; if the guard is removed or changed, the reconcile loop reapplies it, or stops every unit if it cannot, at the next reconcile pass, normally within one interval (30 s by default) after the previous pass and longer while a backup, restore or upgrade holds the control plane. | The guard is applied and read back before every start and by the reconcile loop. Until the next pass, running units are unguarded: a firewall reload that flushes the whole ruleset opens that window (see residual risk). `health` verifies without reapplying, so it reports the gap.           | `isolation: the shipped guard is in force and nothing was added for the fixture`; `install: install.sh builds the images…` (the guard is verified). Removing the guard on a real engine is not checked; the reconcile loop's tests cover it.                      |
| The control plane has no network and is not inside a unit.                                                                                                                                                                                                                                                             | `network_mode: none`, read-only root, no capabilities, two mounts; nothing of it is mounted in a unit.                                                                                                                                                                                            | `isolation: the control plane has no network and nothing of it is mounted in a unit`                                                                                                                                                                              |
| A unit is hardened, and its memory, CPU and processes are limited.                                                                                                                                                                                                                                                     | No capabilities, no-new-privileges, read-only root, no published port; memory (no swap), CPU and pids limits from the account.                                                                                                                                                                    | `hardening: <account>'s unit has no capability…`; `limits: each unit's cgroup values equal its account's limits`; `limits: process exhaustion stays inside the unit…`; `limits: exceeding the memory limit…`; `limits: a busy loop is throttled…`                 |
| In the vm backend, every account boots a kernel of its own and sees none of this server's processes or files.                                                                                                                                                                                                          | A hardware-virtualized runtime gives each unit a guest kernel; the guard counts as verified only after a unit under it reported a kernel other than the host's.                                                                                                                                   | `vm: alice and bob each boot a kernel of their own…`; `vm: alice sees none of the engine host's processes or files…`                                                                                                                                              |
| The host's state is readable by root alone.                                                                                                                                                                                                                                                                            | The state directory, account file, key files and audit log are owner-only.                                                                                                                                                                                                                        | `hardening: the host's state is owner-only`                                                                                                                                                                                                                       |
| A model key is not in any other account's unit.                                                                                                                                                                                                                                                                        | The control plane holds it owner-only and hands it to the unit's environment at start; a backup never contains it.                                                                                                                                                                                | `keys: each key is only in its own unit, and in no output, log, audit line, volume or proxy file`; `backup: the archive holds the state and the access code and never the model key…`                                                                             |
| Only an account that is not deleted is served and gets a certificate; a suspended one answers 503.                                                                                                                                                                                                                     | One site per listed hostname, no catch-all, no on-demand issuance.                                                                                                                                                                                                                                | `tls: known names get a certificate…`; `tls: an unknown name, a name outside the domain and no name at all fail the handshake…`; `lifecycle: suspend leaves no container…`; `lifecycle: delete leaves nothing labelled… and the name stops getting a certificate` |
| Visitors need the access code, and through the proxy reach only their own unit.                                                                                                                                                                                                                                        | The agent's own login and origin checks behind a Host-preserving proxy; each hostname maps to one unit.                                                                                                                                                                                           | `proxy: the access code logs in…`; `proxy: a WebSocket upgrade works with the page credential and is refused…`; `proxy: the connector callback path reaches the right unit…`; `proxy: one model turn per account…`                                                |
| Removing an account leaves nothing of it.                                                                                                                                                                                                                                                                              | A destroy is verified by label; the record, the key file and the route go with it.                                                                                                                                                                                                                | `lifecycle: delete leaves nothing labelled, no file and no process…`; `teardown: nothing of the run is left…`                                                                                                                                                     |
| An upgrade never leaves an account half-upgraded or on a bad image.                                                                                                                                                                                                                                                    | The record names an image id; the new id is recorded only after its unit is healthy, otherwise the previous image is started again.                                                                                                                                                               | `upgrade: rebuilding the image tag changes nothing…`; `upgrade: --all moves every active account…`; `upgrade: an image that never becomes healthy is rolled back…`                                                                                                |
| A restore changes nothing until the whole archive is checked; an archive that is damaged or altered without updating its manifest is refused. A backup is not signed.                                                                                                                                                  | The archive is checked in full (paths, links, special files, size, content hash) before the unit is stopped; a failed restore puts the previous state back. The hash is unkeyed, so a deliberately edited archive with a recomputed manifest passes, and the other-account refusal can be forged. | `restore: a tampered archive is refused…`; the control: `restore: the untampered archive…`                                                                                                                                                                        |
| A failed unit is noticed and repaired.                                                                                                                                                                                                                                                                                 | The reconcile loop restarts a unit that should run, with backoff; `health` reports what is wrong.                                                                                                                                                                                                 | `limits: after the unit dies the reconcile loop restarts it…`; `health: exits 0…`; `health: a unit stopped behind the control plane gives exit 6…`                                                                                                                |

**Residual risk.** These hold after every claim above:

- **A flushed firewall leaves running units unguarded until the next reconcile pass.** Anything that removes the
  guard's table (a firewall reload that starts with `flush ruleset`, which Debian's `nftables.service` does by
  default, another firewall manager, or `nft flush ruleset`) leaves every running unit without its firewall until
  the next reconcile pass: normally within one interval (30 seconds by default) after the previous pass, and longer while a backup, restore or upgrade holds the control plane, which `health` also waits behind. The pass reapplies the table, or stops every unit if it cannot. `health` verifies the
  guard without reapplying it, so a monitor that gets an answer inside that window reports it.
- **The engine is shared, and with the container backend the kernel too.** A flaw in a shared part is a flaw in
  every account and in this server. A container escape on a rootful engine is root on the host, which is why the
  container backend is for trusted accounts only. The vm backend shares the hypervisor and the runtime instead of
  the kernel. Side channels between accounts (CPU cache, timing) remain with both.
- **Root on the runtime host sees what the units hold.** A running unit's model key is in its environment
  (`docker inspect`), also on disk in the engine's container configuration and in any snapshot of the host, and
  the key files, access codes and connector tokens are in the state. There is no encryption at rest, because the
  key to decrypt it would sit beside the file. The agent in a unit can send its own key out through open egress.
- **Units leave through this server's address.** Anything that allowlists that address, and anything the server
  exposes publicly (including through a cloud provider's 1:1 NAT), is reachable from every unit as from the
  internet. Each account's own address is reachable from the others like from any visitor. Accounts share the
  address's reputation and the provider's rate limits.
- **A unit can reach any public address,** and so can send data to hosts outside, as agents do. The guard stops
  private networks, other accounts and this server, not the internet. Units have no IPv6.
- **Disk, disk I/O, network bandwidth and connection-tracking or socket use are not limited per account.** One
  unit can degrade the others and the server, and can fill the disk the volumes share.
- **Every unit is reachable without the proxy, and the proxy is shared.** Any process in this server's network
  namespace can connect to every unit directly over plain HTTP, and the access code is then the only gate. The
  proxy terminates every account's TLS and sees every login and session. Both are shared and trusted like root.
- **The access code sits in places only root can read:** the unit's rotated logs (`docker logs`) and every backup
  file. Treat both like the code itself.
- **The control plane holds the engine socket,** which is as powerful as root on the host; it is kept small
  (no network, no capabilities, no dependencies) rather than made safe to compromise.
- **`health` trusts the control plane's memory of the routes.** The proxy cannot be asked what it serves, so a
  proxy that lost its saved configuration (for example, its config volume was removed) still reports the routes
  as current.
- **The evidence is from a local engine** (a desktop's Linux VM or a test host; for the vm backend a hosted Linux
  machine with KVM), not from your server; a host firewall manager or an unusual resolver setup can behave
  differently on the server.

## What lives where

| Path                                 | What                                                                                      |
| ------------------------------------ | ----------------------------------------------------------------------------------------- |
| `/var/lib/personal-agent-host`       | accounts, per-account key files, audit log, admin socket (0700)                           |
| `/var/lib/personal-agent-host/proxy` | the proxy's generated configuration and admin socket (the proxy's only view of the state) |
| `compose.yaml`, `example.env`        | the bundle and its settings (`.env` is written by the installer)                          |
| `control-plane/`, `guard/`           | the control-plane image and the firewall helper image                                     |
