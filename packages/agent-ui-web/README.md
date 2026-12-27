# @robota-sdk/agent-ui-web

Browser-safe React components and session state for a consumer-owned agent renderer. The public
`/client` entry provides a WebSocket client, session surface, permission and command presentation,
restore support, and a narrow desktop runtime-host contract.

```tsx
import {
  ProductIdentityProvider,
  SessionSurface,
  useWsSession,
} from '@robota-sdk/agent-ui-web/client';

const product = {
  identity: { displayName: 'Cedar Agent', cliName: 'cedar' },
  storage: { browserNamespace: 'cedar.agent' },
} as const;

function AgentView({ url }: { url: string }) {
  const session = useWsSession(url);
  return <SessionSurface state={session} surface="app" />;
}

export function App({ url }: { url: string }) {
  return (
    <ProductIdentityProvider value={product}>
      <AgentView url={url} />
    </ProductIdentityProvider>
  );
}
```

In the **Agents** panel, open a group to compare its current tasks. Select a preview to read
that task's output and use **Back to group** to return. A permission warning can remain after
the task finishes if a tool was refused. Previews come from the current session listing. Opening
one requests its details without starting a new job.

Every component reads the product's display name and browser namespace from `ProductIdentityProvider`
and throws without one.

On a host with session navigation, search names, titles, reply previews and IDs in the sidebar.
Press Down to focus the first match, then Enter to open it. Waiting and Working filters appear
when the host reports live activity. The waiting shortcut always covers the whole directory.

Import `@robota-sdk/agent-ui-web/styles/theme.css` into a page's Tailwind v4 CSS entry, or import
`styles/surface.css` when embedding the surface inside another page. These are bundler CSS assets,
not Node modules. The consumer supplies React, React DOM, Tailwind v4, and its own runtime host.

See the [package guide](docs/README.md) for the component and styling contract.
