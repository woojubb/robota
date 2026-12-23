#!/bin/sh
# Smoke test of the personal agent image against a loopback provider fixture: a turn over the HTTP
# API, the web UI's access-code page, the browser the agent acts through, owner-only state, and the
# protections a managed unit's live changes rest on: the agent runs from an execute-only Node that its
# own user cannot read through, and its signed maintenance channel answers (and stops the unit). Last,
# agents in containers of their own on one state volume: one that runs is never taken for ended, and one
# that was killed is.
# Usage: docker/personal-agent/smoke.sh [image]   (default personal-agent:local; Linux, host network;
# the unit's maintenance channel takes 127.0.0.1:7362 of the host's network while it runs)
set -eu

image="${1:-personal-agent:local}"
root="$(cd "$(dirname "$0")/../.." && pwd)"
port="${SMOKE_PROVIDER_PORT:-18490}"
name="personal-agent-smoke-$$"
shared_volume="$name-shared"
container_id=''
log="$(mktemp)"
fixture_log="$(mktemp)"
preload="$(mktemp)"
keydir="$(mktemp -d)"

cleanup() {
  [ -n "$container_id" ] && docker rm -fv "$container_id" >/dev/null 2>&1 || true
  docker rm -fv "$name-shared-a" "$name-shared-b" "$name-shared-c" >/dev/null 2>&1 || true
  docker volume rm "$shared_volume" >/dev/null 2>&1 || true
  [ -n "${fixture_pid:-}" ] && kill "$fixture_pid" 2>/dev/null || true
  rm -rf "$log" "$fixture_log" "$preload" "$keydir"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

# Static checks, which need no engine: the image installs the execute-only Node, and every start of the
# agent or of the ingress forwarder, in the entrypoint and in the forwarder itself, goes through it.
dockerfile="$root/docker/personal-agent/Dockerfile"
forwarder="$root/docker/personal-agent/ingress-forwarder.mjs"
entrypoint="$(awk '/^COPY / && index($0,"personal-agent-entrypoint") && index($0,"<<") { body=1;next }
                   body && $0=="EOF" {exit}
                   body {print}' "$dockerfile" | grep -v '^[[:space:]]*#')"
[ -n "$entrypoint" ] || { echo "FAIL: the entrypoint is not in the Dockerfile"; exit 1; }
grep -qx 'RUN install -m 0111 -o root -g root /usr/local/bin/node /opt/personal-agent-node' "$dockerfile" \
  || { echo "FAIL: the Dockerfile does not install the execute-only Node"; exit 1; }
if printf '%s\n' "$entrypoint" | grep -E '(^|[;&]|then|else|exec)[[:space:]]+(node|personal-agent)[[:space:]]'; then
  echo "FAIL: the entrypoint starts an ordinary Node or the program's own launcher line"; exit 1
fi
if printf '%s\n' "$entrypoint" | grep -E 'ingress\.mjs|"\$agent_program"' | grep -v '"\$agent_node"'; then
  echo "FAIL: the entrypoint starts the agent or the forwarder without the execute-only Node"; exit 1
fi
[ "$(printf '%s\n' "$entrypoint" | grep -c '"\$agent_node"')" -ge 4 ] \
  || { echo "FAIL: not every entrypoint path starts from the execute-only Node"; exit 1; }
{ grep -q 'spawn(process.execPath' "$forwarder" && ! grep -q "spawn('personal-agent'" "$forwarder"; } \
  || { echo "FAIL: the bridge forwarder starts the agent from an ordinary Node"; exit 1; }
echo "ok: the entrypoint and the forwarder start from the execute-only Node"

[ "$(docker run --rm --entrypoint stat "$image" -c '%a %U %G' /opt/personal-agent-node)" = '111 root root' ] \
  || { echo "FAIL: the execute-only Node is not mode 0111 owned by root"; exit 1; }
echo "ok: the execute-only Node is mode 0111 and owned by root"

[ "$(docker run --rm --entrypoint cat "$image" /etc/machine-id)" = fabbc515660c46bfb634512712dabb68 ] \
  || { echo "FAIL: the image does not carry the fixed machine id"; exit 1; }
echo "ok: the image carries the machine id every build shares"

# What the agent sees as its Node options is written by a preload into the agent alone, since the
# agent's own environment cannot be read from outside once it is protected.
cat >"$preload" <<'JS'
if (process.argv[1] && process.argv[1].endsWith('/personal-agent.mjs')) {
  require('node:fs').writeFileSync('/tmp/agent-node-options', process.env.NODE_OPTIONS ?? '');
}
JS
chmod 0644 "$preload"

# The host's key and this start's identity, which make the unit managed. The private half stays here.
node -e '
const { generateKeyPairSync } = require("node:crypto");
const { writeFileSync } = require("node:fs");
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
writeFileSync(process.argv[1] + "/private.pem", privateKey.export({ type: "pkcs8", format: "pem" }));
writeFileSync(process.argv[1] + "/public.b64", publicKey.export({ type: "spki", format: "der" }).toString("base64"));
' "$keydir"
generation="$(node -p 'require("node:crypto").randomUUID()')"

PORT="$port" FIXTURE_TEXT=PERSONAL_SMOKE_OK node "$root/docker/robota/smoke/provider-fixture.mjs" >"$fixture_log" 2>&1 &
fixture_pid=$!

container_id="$(docker run -d --name "$name" --network host \
  -e PERSONAL_AGENT_PROVIDER=openai -e PERSONAL_AGENT_MODEL=smoke-model \
  -e NODE_OPTIONS='--require=/preload.cjs --max-old-space-size=256' \
  -v "$preload:/preload.cjs:ro" \
  -e PERSONAL_AGENT_MAINTENANCE_KEY="$(cat "$keydir/public.b64")" -e PERSONAL_AGENT_GENERATION="$generation" \
  -e PERSONAL_AGENT_BASE_URL="http://127.0.0.1:$port/v1" \
  -e PERSONAL_AGENT_API_KEY_ENV=SMOKE_KEY -e SMOKE_KEY=smoke-secret-key \
  --cap-drop ALL --security-opt no-new-privileges:true --read-only --tmpfs /tmp \
  "$image")"

for _ in $(seq 1 60); do
  docker logs "$container_id" >"$log" 2>&1
  grep -q 'HTTP API at' "$log" && break
  sleep 1
done
grep -q 'HTTP API at' "$log" || { echo "FAIL: the agent did not start"; cat "$log"; exit 1; }

docker exec -i "$container_id" node - <<'NODE'
const fs = require('node:fs');
const caught = BigInt('0x' + /^SigCgt:\s*([0-9a-f]+)$/m.exec(fs.readFileSync('/proc/1/status', 'utf8'))[1]);
if ((caught & (1n << 14n)) === 0n) throw new Error('the first process has no SIGTERM handler, so a VM runtime kills it');
console.log('ok: the first process handles SIGTERM');
const agents = [];
for (const pid of fs.readdirSync('/proc').filter((value) => /^\d+$/.test(value))) {
  try {
    const args = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0');
    if (args.some((arg) => arg.includes('/personal-agent')) && args.includes('start')) agents.push(pid);
  } catch { /* A process may have exited while looking. */ }
}
if (agents.length !== 1) throw new Error('could not identify the personal agent');
const pid = agents[0];
const program = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0')[0];
if (program !== '/opt/personal-agent-node') throw new Error(`the agent runs from ${program}`);
console.log('ok: the agent runs from the execute-only Node');
// The same user as the agent, which is what a compromised browser would be: the kernel starts the agent
// non-dumpable, so its environment and memory are closed to every process but its own.
for (const file of ['environ', 'mem']) {
  try {
    fs.closeSync(fs.openSync(`/proc/${pid}/${file}`, 'r'));
  } catch (error) {
    if (error.code === 'EACCES' || error.code === 'EPERM') continue;
    throw error;
  }
  throw new Error(`/proc/${pid}/${file} can be opened by the unit's user`);
}
console.log("ok: the unit's user cannot open the agent's environment or memory");
const options = fs.readFileSync('/tmp/agent-node-options', 'utf8');
if (options !== '--require=/preload.cjs --max-old-space-size=256 --disable-sigusr1') {
  throw new Error(`custom Node options were not preserved with inspector protection: ${options}`);
}
console.log('ok: custom Node options retain inspector protection');
NODE

http_url="$(grep -o 'HTTP API at [^ ]*' "$log" | awk '{print $4}')"
token="$(grep -o 'once): .*' "$log" | cut -d' ' -f2)"
gui_url="$(grep -o 'open at [^ ]*' "$log" | awk '{print $3}')"

reply="$(curl -sS -N -X POST -H "authorization: Bearer $token" -H 'content-type: application/json' \
  -d '{"prompt":"Say hello"}' "$http_url/submit")"
echo "$reply" | grep -q '"response":"PERSONAL_SMOKE_OK"' || {
  echo "FAIL: no completed turn"; echo "$reply" | tail -5; echo "provider fixture:"; cat "$fixture_log"; exit 1;
}
echo "ok: a turn completed over the HTTP API"

[ "$(curl -s -o /dev/null -w '%{http_code}' "$http_url/submit" -X POST)" = 401 ] || { echo "FAIL: the HTTP API admitted a request without the bearer"; exit 1; }
echo "ok: the HTTP API refuses a request without the bearer"

curl -sS "$gui_url" | grep -q 'name="code"' || { echo "FAIL: no access-code page"; exit 1; }
echo "ok: the web UI asks for the access code"

# Launched the way the agent launches it: Playwright, the image's Chromium, a profile in the state.
docker exec -w /opt/personal-agent "$container_id" node -e '
const { chromium } = require("playwright");
(async () => {
  const context = await chromium.launchPersistentContext("/home/node/.personal/smoke-profile", {
    headless: true,
    executablePath: process.env.PERSONAL_AGENT_CHROMIUM,
  });
  const page = context.pages()[0] ?? (await context.newPage());
  await page.setContent("<p>browser-ok</p>");
  console.log(await page.textContent("p"));
  await context.close();
})().catch((error) => { console.error(error.message); process.exit(1); });
' | grep -q browser-ok || { echo "FAIL: the browser does not run in the image"; exit 1; }
echo "ok: the agent's browser runs in the image"

[ "$(docker exec "$container_id" stat -c '%a %U' /home/node/.personal)" = "700 node" ] || { echo "FAIL: state is not owner-only"; exit 1; }
if docker exec "$container_id" grep -rq smoke-secret-key /home/node/.personal; then echo "FAIL: the provider key was written to state"; exit 1; fi
docker logs "$container_id" >"$log" 2>&1
if grep -q smoke-secret-key "$log"; then echo "FAIL: the provider key reached the log"; exit 1; fi
echo "ok: state is owner-only and holds no provider key"

# A second process with the unit UID must not be able to open Node's inspector by signal.
# A separate network namespace makes this independent of inspector ports on the host.
docker run --rm --label robota.test=personal-agent-inspector --network none --read-only \
  --cap-drop ALL --security-opt no-new-privileges:true \
  --entrypoint node "$image" -e '
const { spawn } = require("node:child_process");
const http = require("node:http");
const { setTimeout: wait } = require("node:timers/promises");
const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
(async () => {
  try {
    await wait(1000);
    if (!child.kill("SIGUSR1")) throw new Error("could not signal the child");
    await wait(1000);
    if (child.exitCode !== null || child.signalCode !== null) throw new Error("the child stopped");
    const result = await new Promise((resolve) => {
      const request = http.get("http://127.0.0.1:9229/json/list", (response) => {
        response.resume();
        resolve("inspector opened");
      });
      request.setTimeout(2000, () => request.destroy(new Error("inspector check timed out")));
      request.on("error", (error) => resolve(error.code));
    });
    if (result !== "ECONNREFUSED") throw new Error("inspector was not confirmed closed");
    console.log("ok: SIGUSR1 does not open the Node inspector");
  } finally {
    child.kill("SIGTERM");
  }
})().catch((error) => { console.error(error.message); process.exitCode = 1; });
'

# The managed unit's channel, from inside the unit the way the host's helper reaches it: a different
# user, the literal loopback address, one signed request in its environment and nothing in argv.
sign() {
  node -e '
const { createPrivateKey, randomUUID, sign } = require("node:crypto");
const { readFileSync } = require("node:fs");
const [dir, action, operationId, generation, lease] = process.argv.slice(1);
const fields = [1, action, "smoke-account", generation, operationId, randomUUID(), Date.now() + 60000, Number(lease)];
const signature = sign(null, Buffer.from("robota.personal-agent.maintenance.v1\n" + JSON.stringify(fields)),
  createPrivateKey(readFileSync(dir + "/private.pem"))).toString("base64url");
const [version, name, accountId, generated, operation, nonce, expiresAt, leaseMs] = fields;
console.log(JSON.stringify({ version, action: name, accountId, generation: generated, operationId: operation, nonce, expiresAt, leaseMs, signature }));
' "$keydir" "$@"
}
send() {
  docker exec -u 65534 -e PERSONAL_AGENT_MAINTENANCE_REQUEST="$1" "$container_id" node -e '
const socket = require("node:net").connect({ host: "127.0.0.1", port: 7362 });
let answer = "";
socket.setEncoding("utf8");
socket.on("data", (chunk) => { answer += chunk; });
socket.on("connect", () => socket.end(process.env.PERSONAL_AGENT_MAINTENANCE_REQUEST));
socket.on("close", () => { console.log(answer.trim()); });
socket.on("error", (error) => { console.log("error " + error.code); });
setTimeout(() => process.exit(1), 8000).unref();
'
}
operation="$(node -p 'require("node:crypto").randomUUID()')"
# The unit may still be settling what its start began; the host asks again on busy.
answer=''
for _ in $(seq 1 20); do
  request="$(sign quiesce "$operation" "$generation" 60000)"
  answer="$(send "$request")"
  [ "$answer" = '{"status":"busy"}' ] || break
  sleep 1
done
[ "$answer" = '{"status":"idle"}' ] || { echo "FAIL: the signed quiesce was answered $answer"; docker logs "$container_id" 2>&1 | tail -20; exit 1; }
echo "ok: the unit is protected, and quiesces when its host asks"
[ "$(send "$request")" = '{"status":"denied"}' ] || { echo "FAIL: a replayed request was not refused"; exit 1; }
[ "$(send "$(sign resume "$operation" 00000000-0000-4000-8000-000000000000 0)")" = '{"status":"denied"}' ] \
  || { echo "FAIL: a request for another start of the unit was not refused"; exit 1; }
echo "ok: a replayed request and one for another start are refused"
[ "$(send "$(sign stop "$operation" "$generation" 0)")" = '{"status":"stopping"}' ] \
  || { echo "FAIL: the signed stop was not answered stopping"; docker logs "$container_id" 2>&1 | tail -20; exit 1; }
[ "$(docker wait "$container_id")" = 0 ] || { echo "FAIL: the unit did not exit with status 0 after the stop"; exit 1; }
echo "ok: the unit stops itself and exits with status 0"

# Agents that share a state volume, each in a container of its own: a PID namespace and a host name of
# its own on the kernel they share. Each holds a presence mark for as long as it runs.
start_on_shared_volume() {
  docker run -d --name "$1" --network none \
    -e PERSONAL_AGENT_PROVIDER=openai -e PERSONAL_AGENT_MODEL=smoke-model \
    -e PERSONAL_AGENT_BASE_URL="http://127.0.0.1:$port/v1" \
    -e PERSONAL_AGENT_API_KEY_ENV=SMOKE_KEY -e SMOKE_KEY=smoke-secret-key \
    -v "$shared_volume:/home/node/.personal" \
    --cap-drop ALL --security-opt no-new-privileges:true --read-only --tmpfs /tmp \
    "$image" >/dev/null
  for _ in $(seq 1 60); do
    docker logs "$1" 2>&1 | grep -q 'HTTP API at' && return 0
    sleep 1
  done
  echo "FAIL: an agent on the shared volume did not start"; docker logs "$1" 2>&1 | tail -20; exit 1
}
# The presence marks that stand on the volume, as the running container $1 lists them.
marks() {
  docker exec "$1" ls /home/node/.personal/.agent-presence/.locks | grep '\.live\.owner$' | sort
}
count() { printf '%s\n' "$1" | grep -c . || true; }

docker volume create "$shared_volume" >/dev/null
start_on_shared_volume "$name-shared-a"
first="$(marks "$name-shared-a")"
[ "$(count "$first")" = 1 ] || { echo "FAIL: the first agent on the volume does not hold one presence mark"; exit 1; }

start_on_shared_volume "$name-shared-b"
for _ in $(seq 1 30); do
  [ "$(count "$(marks "$name-shared-b")")" = 2 ] && break
  sleep 1
done
# The second agent has looked at the first by now; had it taken it for ended, its mark would be gone.
sleep 3
both="$(marks "$name-shared-b")"
{ [ "$(count "$both")" = 2 ] && printf '%s\n' "$both" | grep -qxF "$first"; } \
  || { echo "FAIL: a second agent took the first, which runs in another container, for ended"; printf '%s\n' "$both"; exit 1; }
echo "ok: an agent that runs in another container on the same volume is never taken for ended"

docker kill "$name-shared-a" >/dev/null
start_on_shared_volume "$name-shared-c"
for _ in $(seq 1 30); do
  after="$(marks "$name-shared-b")"
  printf '%s\n' "$after" | grep -qxF "$first" || break
  sleep 1
done
if printf '%s\n' "$after" | grep -qxF "$first"; then
  echo "FAIL: the mark of a killed agent still stands after the next agent started"; printf '%s\n' "$after"; exit 1
fi
second="$(printf '%s\n' "$both" | grep -vxF "$first")"
{ [ "$(count "$after")" = 2 ] && printf '%s\n' "$after" | grep -qxF "$second"; } \
  || { echo "FAIL: the agents that run do not each hold their own presence mark"; printf '%s\n' "$after"; exit 1; }
echo "ok: a killed agent is taken for ended by the next one, and the one that runs keeps its mark"

echo "PASS"
