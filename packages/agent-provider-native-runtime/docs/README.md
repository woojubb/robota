# agent-provider-native-runtime Docs Index

`@robota-sdk/agent-provider-native-runtime` is a private, never-published managed-run provider for a
pinned local native agent runtime. What it guarantees and why is in [SPEC.md](SPEC.md).

## Install root

The native SDK and its executable are not workspace dependencies. Install them once on the owner's
machine into a directory outside the repository (owner-only; created if absent):

```sh
pnpm --filter @robota-sdk/agent-provider-native-runtime install-native-runtime -- --root <dir>
```

The script copies `native-runtime/package.json` and `native-runtime/package-lock.json` into the
root, runs `npm ci --ignore-scripts` there, and verifies the result the same way the provider does
before every turn. A host passes the same directory as `nativeRoot`.

## CLI entry

The published CLI never imports this package. `src/cli-entry.ts` starts the CLI from source with the
built-in provider definitions plus the native-runtime one, bound to the install root:

```sh
pnpm --filter @robota-sdk/agent-provider-native-runtime run cli --native-root <dir> --serve
```

`NATIVE_RUNTIME_ROOT` names the root when the flag is absent. A profile selects the provider with
`"type": "native-runtime"` and a credential reference (`"apiKey": "$ENV:<NAME>"` or `apiKeyRef`); a
base URL on this machine confines the native process to loopback. Managed turns run only on the
served surfaces (`--serve`, `acp`, `mcp serve`), which keep the durable journal; a tool call that would
wait for a person mid-turn is refused, so the tools a turn may use need allow rules or a permission
mode that admits them.

## Loopback qualification

Local only, macOS only, never part of `test`. It runs the real executable against a simulated model
API on 127.0.0.1 with a synthetic credential:

```sh
NATIVE_RUNTIME_ROOT=<dir> pnpm --filter @robota-sdk/agent-provider-native-runtime qualify
```

## Changing the pin

Edit `native-runtime/package.json`, regenerate its lockfile with
`npm install --package-lock-only --ignore-scripts` in a scratch copy, update the checksum table in
`src/native-executable.ts` from the new SDK manifest, reinstall the root and run the qualification.
