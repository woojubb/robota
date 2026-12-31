# Linux test renderer

Desk can send an already checked public page to the same renderer on a Linux test host.
This is a separate destination for that page, its approved public assets and the
coordinates of a one-use action. The operator of the test host can see those
documents. Private sign-in tabs, account storage, model execution and connection
credentials stay on their existing paths.

## Isolate the browser

The trusted executor generates a fresh 32-byte scope for every root read. The
private entry forwards a JSON object with exactly `scope` and `request`. The relay
authenticates `POST /render`, consumes the scope and forwards just the checked
request. One new open gets one private connection. A click or release must match
both the scope and its current one-use handle. A checked link can open a fresh
document after the previous one has closed. A stale connection cannot resume a tab.

Each accepted Unix connection starts one [renderer](../agent-browser/server.mjs)
via a fixed systemd service. Only its standard streams connect it to the relay.
The container gets no network, host mounts, credentials or host commands.
The relay has a read-only mount of the activation directory and no access to
the Docker API. Only the tunnel client has an outbound network. No service
publishes a port. The host unit runs a fixed Docker command with daemon access.
Keep both units root-owned and restrict access to the socket to the relay UID.

The relay and socket admit up to ten concurrent views. An extra open is refused
while full. Each container has one CPU, 1,280 MiB of memory, a limit of 384 processes
and threads, a temporary writable
directory and a read-only root. Allow 12.5 GiB for all ten plus the relay, host
and other services. A finished view closes its connection. Idle handles expire
after 45 seconds. The disposable process has a three-minute maximum lifetime.
This bounds abandonment after a relay crash. Neither users nor tasks share
a browser container, even if they open the same URL.

Use Linux with systemd, a local Docker engine, and Compose 2.20.2 or newer.
The units assume /usr/bin/docker, the docker group and a relay mapped to host
UID 1000. Check these before installation. Keep the two sibling build contexts
`agent-browser` and `agent-browser-relay` together. Each includes an allowlist.

## Prepare an operator-controlled connection

Set `DESK_BROWSER_SECRETS` to an absolute, access-restricted directory **outside**
the checkout on the host running Compose. Use separate credentials per environment.
Compose mounts local files as read-only secrets, preserving host file ownership.

| File          | Readable by | Purpose                                                                                                                                 |
| ------------- | ----------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `relay-token` | UID 1000    | A fresh 32-byte random value in unpadded base64url encoding (43 characters, optional trailing LF). Share only with the trusted gateway. |
| `tunnel.json` | UID 65532   | The credential of this dedicated tunnel. Keep the account management certificate off the host.                                          |
| `tunnel.yml`  | UID 65532   | Map only the selected hostname and render path to the relay.                                                                            |

Configure a dedicated HTTPS hostname pointing to this tunnel. This is an example
of `tunnel.yml` with placeholders.

```yaml
tunnel: <dedicated tunnel UUID>
credentials-file: /run/secrets/tunnel.json
ingress:
  - hostname: render-test.example.org
    path: ^/render$
    service: http://relay:8080
  - service: http_status:404
```

Keep credentials out of environment arguments, build contexts, logs and browser
responses. The relay token must be different from any app, platform or executor
credential. The hosted gateway restricts submission to an approved service. Desk
controls which people can choose this destination.

## Start and verify

Run the following from this directory on the Linux host after setting the directory
variable and provisioning the files.

```sh
docker build --tag robota-desk-renderer:isolated ../agent-browser
sudo systemd-analyze verify "$PWD/robota-desk-browser.socket" "$PWD/robota-desk-browser@.service"
sudo install -o root -g root -m 0644 robota-desk-browser.socket robota-desk-browser@.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now robota-desk-browser.socket
docker compose -p desk-render-test config --quiet
docker compose -p desk-render-test up -d --build --wait
docker compose -p desk-render-test exec -T relay node --input-type=module < smoke.mjs
```

The smoke test runs two independent synthetic pages and checks authentication,
cross-task denial, changed captures, clicks, replay refusal and release.
On a free host, verify the full limit and refusal of the next task with
`docker compose -p desk-render-test exec -T -e SMOKE_COUNT=10 relay node --input-type=module < smoke.mjs`.
Check that `docker ps --filter label=robota.desk.isolated=1` empties afterwards. Separately
verify a request without authorization is refused at the HTTPS hostname and a
synthetic document works through the gateway before enabling the test account.
For development, `node --test relay.test.mjs` runs the transport checks locally with
an ephemeral socket and no credentials.

## Maintenance

Before replacing a shared deployment, disable new test selections and let active
runs finish. Install and test the isolated service first. Replace the relay, remove
the old shared renderer and deliver the matching scoped gateway and executor before
enabling account selection. Old unscoped calls fail closed. Roll back by disabling
the test audience and restoring a known-good scoped release. Never put an unscoped
renderer behind an enabled public selection.

Disable new selections before maintenance and let active runs finish. An
unavailable or expired session must stop. Never retry a click against a different
host. To replace only the relay, use
`docker compose -p desk-render-test up -d --build --no-deps relay`. For a credential
rotation, replace the file, update its matching gateway secret and recreate the
affected service so the mount and process both see the new value. Repeat the
checks before restoring access. To stop the stack, use
`docker compose -p desk-render-test down`, then
`sudo systemctl disable --now robota-desk-browser.socket` after running services exit. Remove the dedicated route and revoke
its credentials when retiring it permanently.

## Use a private HTTP service

An alternative to routing a public hostname to the tunnel is to register a private
HTTP service for host `relay`, port 8080, using the same dedicated tunnel. Use
`warp-routing.enabled: true` in the tunnel configuration with only the final
`http_status:404` ingress rule. This avoids publishing the origin in DNS.
Bind **only** that service as `RELAY` to [the optional entry](entry.mjs).
It accepts one path and verifies the digest before contacting the private service.
The relay independently verifies the credential. Use a unique credential per installation.

Deploy the entry with an operator-local configuration. Set `RELAY_DIGEST` to the
lowercase hexadecimal SHA-256 of the exact bytes of `Bearer ` followed by the
43-character relay token, without a newline. Disable preview URLs, request logging
and tracing. Use a separate HTTPS origin. No request may supply a destination.

## Connect Desk accounts

1. Install the updated platform, including the executor, before enabling Desk.
   Set the platform's `TEST_BROWSER_ORIGIN` to the canonical HTTPS origin without
   a trailing slash. Set `TEST_BROWSER_TOKEN` to the relay token on the platform only.
2. Generate a **different** random 32-byte unpadded base64url value for
   `TEST_BROWSER_ACCESS` and provision it on the platform and Desk as server secrets.
   The application presents it only when submitting a test run. The hosted gateway
   checks it before admission and removes it from the request. It never goes to Linux.
3. For a restricted installation omit `TEST_BROWSER_AUDIENCE` and set `TEST_BROWSER_USERS=delivery-check`
   on Desk for the reserved check account. Verify a managed task and a test task.
   The hosted production configuration sets `TEST_BROWSER_AUDIENCE=signed-in` so everyone
   signed in can opt in. The managed host stays the default. See [Desk settings](../../apps/assistant/docs/README.md#browser-views-in-a-conversation).
4. To disable new selections, set `TEST_BROWSER_AUDIENCE=off` on Desk. Let admitted tasks
   finish or cancel them. Remove the application grants, relay configuration, entry
   and service when retiring the installation. In-flight requests cannot be recalled.
   A test run intentionally has no managed browser bit in storage so older executors
   cannot dispatch its pages to the commercial renderer. Keep the current Desk
   schema when rolling back routing. Older binaries cannot read a newer profile.
