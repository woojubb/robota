# Linux test renderer

Desk can send an already checked public page to the same renderer on a Linux test host.
This is a separate destination for that page, its approved public assets and the
coordinates of a one-use action. The operator of the test host can see those
documents. Private sign-in tabs, account storage, model execution and connection
credentials stay on their existing paths.

## Isolate the browser

The [renderer](../agent-browser/server.mjs) has no network, no host bind mounts and
no credentials. Its only connection is a local Unix socket shared with the relay.
Keep one renderer per stack because an interactive handle belongs to that process.
Restarting it discards all retained pages. The relay checks one bearer value, accepts
only JSON `POST /render` requests and forwards the body through the socket. It has
an internal network shared only with the tunnel client. Only the client has an
outbound network. No service publishes a port.

Use a Linux Docker engine with local tmpfs volumes and Compose 2.20.2 or newer.
The renderer is limited to one CPU and 3 GiB. Keep the two sibling build contexts
`agent-browser` and `agent-browser-relay` together. Each includes an allowlist.
Build the renderer again when its sources or base image change. Updating the relay
alone does not require interrupting a running browser.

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
docker compose -p desk-render-test config --quiet
docker compose -p desk-render-test up -d --build --wait
docker compose -p desk-render-test exec -T relay node --input-type=module < smoke.mjs
```

The smoke test runs a synthetic page through the relay and browser. It checks
authentication, a changed capture, a click, replay refusal and release. Separately
verify a request without authorization is refused at the HTTPS hostname and a
synthetic document works through the gateway before enabling the test account.
For development, `node --test relay.test.mjs` runs the transport checks locally with
an ephemeral socket and no credentials.

## Maintenance

Disable new test selections before maintenance and let active runs finish. An
unavailable or expired session must stop. Never retry a click against a different
host. To replace only the relay, use
`docker compose -p desk-render-test up -d --build --no-deps relay`. For a credential
rotation, replace the file, update its matching gateway secret and recreate the
affected service so the mount and process both see the new value. Repeat the
checks before restoring access. To stop the stack, use
`docker compose -p desk-render-test down`. Remove the dedicated route and revoke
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

## Connect a test account

1. Install the updated platform, including the executor, before enabling Desk.
   Set the platform's `TEST_BROWSER_ORIGIN` to the canonical HTTPS origin without
   a trailing slash. Set `TEST_BROWSER_TOKEN` to the relay token on the platform only.
2. Generate a **different** random 32-byte unpadded base64url value for
   `TEST_BROWSER_ACCESS` and provision it on the platform and Desk as server secrets.
   The application presents it only when submitting a test run. The hosted gateway
   checks it before admission and removes it from the request. It never goes to Linux.
3. Use `TEST_BROWSER_USERS=delivery-check` on Desk for the reserved test account.
   Verify a managed task and a test task. Do not enable ordinary accounts by default.
   See [Desk settings](../../apps/assistant/docs/README.md) for selection and withdrawal.
4. To disable new selections, remove the Desk allowlist first. Let admitted tasks
   finish or cancel them. Remove the application grants, relay configuration, entry
   and service when retiring the installation. In-flight requests cannot be recalled.
   A test run intentionally has no managed browser bit in storage so older executors
   cannot dispatch its pages to the commercial renderer. Keep the current Desk
   schema when rolling back routing. Older binaries cannot read a newer profile.
