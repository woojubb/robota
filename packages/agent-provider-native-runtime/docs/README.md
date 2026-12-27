# agent-provider-native-runtime Docs Index

`@robota-sdk/agent-provider-native-runtime` is a private, never-published managed-run provider for a
pinned local native agent runtime. What it guarantees and why is in [SPEC.md](SPEC.md).

## Install root

The native SDK and its executable are not workspace dependencies. Install them once on the owner's
machine into a directory outside the repository (owner-only; created if absent):

```sh
pnpm --filter @robota-sdk/agent-provider-native-runtime install-native-runtime -- --root <dir>
```

The script writes `native-runtime/install-manifest.json` as `package.json` in the install root and
copies the pinned `package-lock.json` beside it. It runs `npm ci --ignore-scripts` there and verifies
the result with the same checks the provider uses. A host passes the same directory as `nativeRoot`.

## CLI entry

The Node CLI enables this provider only when `NATIVE_RUNTIME_ROOT` names a user-installed runtime
root. The standalone binary directs you to the Node CLI when you select this provider.
Select it with `"type": "native-runtime"` and reference your own Console API key in the profile,
for example `"apiKey": "$ENV:ANTHROPIC_API_KEY"`. The key is billed under its owner's API account,
not a Claude subscription. This provider needs the macOS process sandbox; the
provider refuses a profile without an install root, and the first turn verifies the installed
runtime. Install the runtime and configure the credential reference before selecting this profile.
For subscription use, sign in directly in [Claude Code](https://code.claude.com/docs/en/authentication).
Keep its setup-token in that environment. To choose API billing, set `ANTHROPIC_API_KEY` in
the Node CLI environment and configure a reference under the desired profile name.

```sh
robota --configure-provider native --type native-runtime --model claude-sonnet-4-6 \
  --api-key-env ANTHROPIC_API_KEY --set-current
```

Start a new conversation. A subscription transcript cannot resume under API billing.

The workspace launcher (`scripts/dev/native-runtime-cli.mjs`) starts the CLI from source and adds the
native-runtime definition bound to the install root; the root flag and the fixture variables are the
launcher's, not the CLI's. A scoped install needs both the CLI and the
native provider:

```sh
pnpm --filter @robota-sdk/agent-provider-native-runtime run cli --native-root <dir>
```

`NATIVE_RUNTIME_ROOT` names the root when the flag is absent. A profile selects the provider with
`"type": "native-runtime"` and an API key reference (`"apiKey": "$ENV:<NAME>"` or `apiKeyRef`); a
model-service profile can omit `baseURL` or set it to `https://api.anthropic.com` with an optional
trailing slash. For a local fixture, run the owner-local source entry with
`NATIVE_RUNTIME_LOOPBACK_ENDPOINT` set to an HTTP root at `127.0.0.1` or `[::1]` with an explicit test
port, and put the synthetic credential in `NATIVE_RUNTIME_LOOPBACK_TOKEN`. Set the fixture
profile's `baseURL` to the exact endpoint and its `apiKey` to `"$ENV:NATIVE_RUNTIME_LOOPBACK_TOKEN"`.
The source entry hands the credential to the native fixture and confines its process to loopback.

Managed turns run on every surface that keeps the durable journal (the terminal UI, print mode,
`--serve`, `acp`, `mcp serve`; not with `--no-session-persistence`); a tool call that needs the
person's approval is asked mid-turn while the native process waits, and is denied where no one can
answer (print mode).

## Continuation

A conversation keeps one native process across its committed turns, so a later turn sends only the
new user message. When the native runtime confirms a clean stop after Esc, the process and the
turn’s recorded work stay available for the next message.
A confirmed interruption with a saved partial reply and no tool activity can also be resumed from a
new CLI process. The CLI saves a fresh restart position once it verifies and records the interruption.

A changed tool set is refused and the original tools can still continue the conversation. A plain
session can use `--resume <session-id>` after its process ends if the host sealed its latest native
position. The credential reference, provider route, runtime installation, model, workspace and
tools must still match. When the host verifies a terminal HTTP 400, HTTP 403, or HTTP 422 rejection
before streamed output or tool activity, the CLI displays a fixed error and the next message can
continue the conversation. Restart requires a new position sealed for that failure. After dispatch,
other failures and cancellations without a confirmed clean stop retire the previous restart position.
Start a new conversation with `/clear` in those cases.

Native runtime transcripts and their execution journals have no sealed format. Secure activation
reports the legacy journal location while the original files are still intact. Preserve any journal
data you need in encrypted storage, then remove the legacy plaintext copies from the reported
location before enabling secure conversations. Moving or removing those files also retires their
native restart positions.

## Loopback qualification

Local only, macOS only, never part of `test`. It runs the real executable against a simulated model
API on 127.0.0.1 with a synthetic credential:

```sh
NATIVE_RUNTIME_ROOT=<dir> pnpm --filter @robota-sdk/agent-provider-native-runtime qualify
```

## Changing the pin

Edit `native-runtime/install-manifest.json` and copy it to `package.json` beside a scratch copy of
the lockfile. Regenerate the lockfile there with `npm install --package-lock-only --ignore-scripts`
and copy the result back. Update the checksum table in `src/native-executable.ts` from the new SDK
manifest, reinstall the root and run the qualification.
