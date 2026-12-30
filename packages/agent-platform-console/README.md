# Embedded platform console

Add a browser interface when composing a [platform host](../agent-platform/). A host that omits
`assets` has no built-in interface. This private workspace package embeds the page, script and
stylesheet together for both Node and edge hosts.

```ts
import { createStandaloneHost, type IStandaloneHostOptions } from '@robota-sdk/agent-platform';
import { consoleAssets } from '@robota-sdk/agent-platform-console';

export function withConsole(options: IStandaloneHostOptions) {
  const title = 'Example workspace';
  return createStandaloneHost({
    ...options,
    clientName: title,
    assets: consoleAssets({
      title,
      links: { privacy: 'https://example.org/privacy' },
    }),
  });
}
```

Mount the gateway at the origin root. It serves the page at `/` and `/console`. Browser requests use
the same origin and session. Set `apiUrl` to show an alternate API address in integration examples.
Set `clientName` separately for the host's mail and sign-in flows.

Use `ICapabilityGuide` and `ICapabilityLanding` when authoring optional `guide` and `landing` fields
in the gateway's `capabilityDetails` map. Each key identifies a capability offered by the host.
The [server composition](../../apps/agent-server/src/console/) supplies the hosted product's content.

After editing browser sources, regenerate and verify the embedded module from the repository root.

```sh
pnpm --filter @robota-sdk/agent-platform-console run console
pnpm --filter @robota-sdk/agent-platform-console test
```
