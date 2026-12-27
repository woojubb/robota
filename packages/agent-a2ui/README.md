# @robota-sdk/agent-a2ui

Show an agent's [A2UI 1.0](https://a2ui.org/specification/v1.0-a2ui/) responses as interactive surfaces. Use the message helpers in a service or a custom renderer. Import the React adapter only in a browser host. Neither entry requires a Robota session or an A2A transport.

## Try a choice locally

From this package in an installed workspace, build the library and serve the example on loopback.

```sh
pnpm build
demo=$(mktemp -d)
cp examples/index.html "$demo/"
pnpm exec esbuild examples/choice.tsx --bundle --platform=browser --format=esm --jsx=automatic --outfile="$demo/choice.js"
python3 -m http.server 8080 --bind 127.0.0.1 --directory "$demo"
```

Open [the example](http://127.0.0.1:8080) and choose a time. The [host](examples/choice.tsx) validates the selection and updates a bound text field locally. No account or model is needed.

## Send a surface

```ts
import { A2UI_BASIC_CATALOG, toA2UIPart } from '@robota-sdk/agent-a2ui';

const part = toA2UIPart([
  {
    version: '1.0',
    createSurface: {
      surfaceId: 'receipt',
      catalogId: A2UI_BASIC_CATALOG,
      components: [{ id: 'root', component: 'Text', text: 'Order received' }],
    },
  },
]);
```

For the [A2A extension](https://a2ui.org/specification/v1.0-a2ui-extension-specification/), advertise and negotiate `A2UI_EXTENSION` with the peer. Include `a2uiRendererMetadata()` in the user message metadata on each supported turn. Use structured messages through the A2A client. Append the part to the response message's parts alongside a text fallback. Preserve the context and task when sending a user action back. The helpers produce JSON data parts with the `application/a2ui+json` metadata marker.

`parseA2UI` and `readA2UIPart` validate whole lists for callers that need a strict boundary. `readA2UIActions` decodes the return path. Readers accept wire JSON and decoded data parts and ignore unrelated modalities. Validation of message envelopes does not authorize their contents.

## Render in a browser

Install React and React DOM 18 or 19, matching React types for TypeScript, `@a2ui/react@0.17.3` and its `zod@^3.25.76` peer alongside the workspace library.

```tsx
import { toA2UIActionPart } from '@robota-sdk/agent-a2ui';
import { A2UISurfaces, createA2UIRenderer } from '@robota-sdk/agent-a2ui/react';

const renderer = createA2UIRenderer({
  allowedActions: ['pick'],
  onAction(event) {
    const response = toA2UIActionPart(event);
    // Verify the active conversation, choice and permission before forwarding response.
  },
});
renderer.applyPart(part);
const view = <A2UISurfaces renderer={renderer} />;
```

Keep one renderer per conversation and call `renderer.dispose()` on exit. Pass raw message lists to `apply` or an A2A part to `applyPart`. Both process messages in order and report rejected indices in an `AggregateError` after applying valid siblings. Keep the fallback for rejected content. Replaying the entire list can duplicate successful updates.

The React adapter supports a local subset of the Basic Catalog with Text, Button, Row, Column, Card, Divider, TextField and CheckBox. Use `{ "@path": "/name" }` for bindings. The adapter rejects other widgets, remote catalogs, function calls and automatic model sharing. An allowed event name only reaches the supplied callback. Treat its context as untrusted, validate it and require explicit approval before side effects. The library sends nothing on its own.

## Receive a response from another agent

For an A2A peer that accepts capability metadata, use the existing renderer with `@robota-sdk/agent-a2a` and `@a2a-js/sdk@1.3.0`. Include Node types for the reference SDK's TypeScript declarations. Replace the example origin with your trusted service.

```ts
import { SendMessageRequest } from '@a2a-js/sdk';
import { connectA2A } from '@robota-sdk/agent-a2a';
import { A2UI_MIME_TYPE, a2uiRendererMetadata } from '@robota-sdk/agent-a2ui';

const remote = await connectA2A('https://meet.example');
const reply = await remote.client.sendMessage(
  SendMessageRequest.fromJSON({
    message: {
      role: 'ROLE_USER',
      messageId: crypto.randomUUID(),
      metadata: a2uiRendererMetadata(),
      parts: [{ text: 'Show meeting times' }],
    },
    configuration: { acceptedOutputModes: [A2UI_MIME_TYPE, 'text/plain'] },
  }),
);
const parts = 'parts' in reply ? reply.parts : reply.artifacts.flatMap((item) => item.parts);
for (const item of parts) {
  try {
    if (!renderer.applyPart(item) && item.content?.$case === 'text') {
      console.log(item.content.value);
    }
  } catch {
    console.warn('Some surface updates were rejected.');
  }
}
```

Send an approved selection as `parts: [toA2UIActionPart(event)]` on the next turn with a fresh message ID, the original context ID and the same renderer metadata. Include the task ID for a task awaiting input. For a running task, follow its updates. The built-in A2A text router advertises plain text. Use a peer that returns structured parts for this flow.
