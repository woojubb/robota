# Personal agent image

The personal agent (`apps/personal-agent`) built from this repository's sources, with Chromium for the
agent's own browser. How to use the agent is in [content/guide/personal-agent.md](../../content/guide/personal-agent.md).

```sh
docker build -f docker/personal-agent/Dockerfile -t personal-agent:local .
docker/personal-agent/smoke.sh personal-agent:local
export OPENAI_API_KEY=... PERSONAL_AGENT_MODEL=...   # the key, and a model your provider serves
docker compose -f docker/personal-agent/compose.yaml up
```

- **Configuration** comes from the environment at each start: `PERSONAL_AGENT_PROVIDER`,
  `PERSONAL_AGENT_MODEL`, optional `PERSONAL_AGENT_BASE_URL`, `PERSONAL_AGENT_API_KEY_ENV`, the name of
  the variable holding the key, and optional `PERSONAL_AGENT_CONTEXT_WINDOW`, the model's context window
  in tokens when no provider table lists it (without one, nothing is compacted automatically). The launcher settings take effect at every start and stay in the
  environment. The Personal Agent settings show the active model when the launcher manages it.
- **Hosted units:** a host that runs the image on a network of its own (`apps/personal-agent-host`) sets
  `PERSONAL_AGENT_INGRESS_ADDR` to the unit's address; the entrypoint then also runs a small forwarder
  (from the same execute-only Node) that relays the agent's two ports from that address to its loopback
  ones. Unset, nothing changes.
- **Network:** local mode listens on loopback only, so the container uses the host's network
  (`network_mode: host`, Linux).
- **Hardening:** the program is root-owned and read-only. The agent runs as `node`, with every
  capability dropped, `no-new-privileges` and a read-only root filesystem. Its only writable places are
  the state volume and `/tmp`. The browser's crash-report database and font cache (`XDG_CONFIG_HOME`,
  `XDG_CACHE_HOME`) live in the state volume; without a writable one Chromium aborts at launch.
  The entrypoint adds `--disable-sigusr1` to `NODE_OPTIONS`, preserving other supplied options and
  preventing another process in the unit from enabling the Node inspector by signal. A process that
  shares the unit's user can still write the state and end the agent, but cannot read the agent's memory
  or environment (next item). An alternative entrypoint must retain both protections itself.
- **Execute-only Node:** `/opt/personal-agent-node` is a root-owned, mode `0111` copy of the image's Node,
  and the entrypoint starts the agent and the ingress forwarder from it by name; the program's own
  `#!/usr/bin/env node` line would find the ordinary Node, so nothing else may start the agent. The
  kernel starts a program it may not read as non-dumpable, so another process of the same user (the
  browser, a page it renders) cannot read the agent's memory or environment, attach to it with `ptrace`
  or take its descriptors with `pidfd_getfd`. The ordinary Node stays for the health check and one-off
  commands such as `personal-agent access-code`.
- **Managed units:** a host that sets `PERSONAL_AGENT_MAINTENANCE_KEY` (the base64 of its Ed25519 public
  key) and `PERSONAL_AGENT_GENERATION` (a UUID version 4 for this container start) makes the unit
  managed. It binds `127.0.0.1:7362` before anything else starts and takes the host's signed quiesce,
  resume and stop requests there; the host's helper reaches it from inside the unit as another user.
  Both variables come from the container's environment only, never from the state volume's `.env`; a
  malformed value, or a port that cannot be bound, stops the start. Because the bridge forwards the
  container's own port `7362`, `PERSONAL_AGENT_BRIDGE_INGRESS=true` cannot be combined with them. A unit
  that finds its own process readable still binds the channel but answers every request `unsupported`,
  and says why in its log. A stop refused before the unit closes its listeners leaves it running as it
  was; one that fails after that cannot reopen them, so the unit answers `conflict`, waits for the host's
  helper to hang up and exits with status 1, for the host to restart.
- **On a server:** [`server/`](server/) publishes the agent over HTTPS with Caddy, and
  [`server/install.sh`](server/install.sh) sets it up on a fresh Ubuntu 22.04+ or Debian 13+ VPS. The agent still
  binds loopback only; set `PERSONAL_AGENT_PUBLIC_URL` and the image starts it with `--server`.
- **Behind a proxy that re-signs TLS,** pass its CA as a build secret
  (`--secret id=extra-ca,src=<file>`). It is used for the install step only.

## Run one unit per user on your Docker platform

Build the image from a pinned source revision, then deploy the same image ID or registry digest to
each user. Give every instance its own name, network, HTTPS origin, provider configuration and state
volume. Map your authenticated user's ID to those resources in your backend so a retry or later visit
uses the same instance. To delegate provisioning and routing to Robota, use the
[Personal Agent host API](../personal-agent-host/README.md#provision-from-another-service).

For a TLS proxy on the Docker host, run the following once per account. In this example the platform
has prepared an owner-only `agent.env` with `PERSONAL_AGENT_PROVIDER`, `PERSONAL_AGENT_MODEL`,
`PERSONAL_AGENT_API_KEY_ENV` and the key variable it names. The platform can inject those same values
from its secret store.

```sh
account=agent-alice
docker network create "$account"
docker volume create "$account"
docker run -d --name "$account" --network "$account" \
  --mount "type=volume,src=$account,dst=/home/node/.personal" \
  --read-only --tmpfs /tmp:rw,nosuid,nodev,size=256m \
  --cap-drop ALL --security-opt no-new-privileges:true \
  --memory 1g --cpus 1 --pids-limit 256 --restart unless-stopped \
  --publish 127.0.0.1::7362 --publish 127.0.0.1::7363 \
  --env-file agent.env \
  -e PERSONAL_AGENT_BRIDGE_INGRESS=true \
  -e PERSONAL_AGENT_PUBLIC_URL=https://agent-alice.example.com \
  personal-agent:local
docker port "$account"
```

- Route HTTPS requests to the published GUI port (container port `7362`). Send `/ws/*` to the
  WebSocket port (`7363`) with `/ws/` stripped. Preserve the query string, `Host`, `Origin` and the
  WebSocket upgrade. A proxy/sidecar on the private network can use the container name and the same
  two container ports directly. The loopback CLI API remains inside the unit.
- Readiness is HTTP `200` on `GET /` through the GUI port with the public `Host` header. Once ready,
  run `docker exec "$account" personal-agent access-code` and deliver the code to its authenticated
  owner. Keep the unit's startup logs private because they contain local credentials.
- Mount the same volume when replacing an instance. It holds the access code, conversations,
  goals, workspace and connector state. Initialize platform-provided state directories with UID
  `1000` ownership and mode `0700` before mounting them. Keep the account's HTTPS origin stable so
  browser and connector sign-ins keep working.
- The hosting platform owns TLS, quotas, network policy and backups. Ordinary Docker containers
  share the host kernel. Use the [Personal Agent host's VM backend](../personal-agent-host/README.md#the-vm-backend)
  or platform-provided VM isolation when hosting untrusted accounts.
