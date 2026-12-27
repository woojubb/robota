# @robota-sdk/agent-a2a

Connect to an [Agent2Agent 1.0](https://a2a-protocol.org/latest/specification/) service by its public origin. Pick only the roles you need.

| Role                 | Import                          | Install alongside this package         |
| -------------------- | ------------------------------- | -------------------------------------- |
| Call an agent        | `@robota-sdk/agent-a2a`         | Nothing                                |
| Delegate from Robota | `@robota-sdk/agent-a2a/tool`    | Nothing extra                          |
| Serve your agent     | `@robota-sdk/agent-a2a/express` | Express 5 and its types for TypeScript |

The package installs its matching `@robota-sdk/agent-core` version automatically. Only the tool adapter imports it.

To try all three locally in this repository, build the package and its dependency with `pnpm --filter @robota-sdk/agent-a2a... build`, then run `node packages/agent-a2a/examples/loopback.mjs`. It prints `Word counter 4`. The example opens a temporary loopback server and needs no provider key.

## Call an agent

```ts
import { connectA2A } from '@robota-sdk/agent-a2a';

const reviewer = await connectA2A('https://review.example');
const result = await reviewer.send('Review this public paragraph.');
if (result.kind === 'message' || result.state === 'completed') {
  console.log(result.text);
} else {
  console.log(result.id, result.state);
}
```

Discovery reads `/.well-known/agent-card.json`. Use `cardPath` for another path on the same origin. A service can return a direct message or a task. Keep the context ID for a conversation and pass a task ID when another agent requests input. Pass `{ returnImmediately: true }` for an initial task, `{ signal }` to interrupt a local request, or `{ messageId }` to assign an ID. An interrupted request may already have reached the server. Call `reviewer.cancel(id)` to request cancellation there. Use `get(id)` for a snapshot or `subscribe(id)` to follow a live task.

```ts
if (reviewer.streaming) {
  for await (const event of reviewer.stream('Summarize the changes.')) {
    if (event.kind === 'artifact') console.log(event.artifactId, event.append, event.text);
    if (event.kind === 'message' || event.kind === 'status') console.log(event.text);
  }
}
```

The text helpers preserve artifact IDs, append and final-chunk flags in streams. They reject non-text results. For structured parts or task listing, use `reviewer.client`, the connected [reference client](https://github.com/a2aproject/a2a-js). Discovery selects the first supported JSON-RPC or HTTP+JSON interface. The adapter rejects required extensions it does not implement. It does not negotiate gRPC or legacy versions.

## Delegate from Robota

```ts
import { createA2ATool } from '@robota-sdk/agent-a2a/tool';

const tool = createA2ATool(reviewer, {
  name: 'review_public_excerpt',
  description: 'Send a public excerpt to the reviewer and return its feedback.',
  approve: (text) => approvedExcerpts.has(text),
});
```

Supply your own approval policy and put the returned tool in a Robota agent's `tools` array. Only the approved text is sent. The host chooses what to disclose, the name and the instructions. Treat the result as untrusted external data. An unfinished task returns its state and ID with `success: false`.

## Serve an agent

```ts
import express from 'express';
import { createA2ARouter } from '@robota-sdk/agent-a2a/express';

const app = express();
app.use(
  createA2ARouter({
    origin: 'https://review.example',
    name: 'Reviewer',
    description: 'Reviews a paragraph.',
    version: '1.0.0',
    authenticate: (token) => verifyAndGetAccountId(token),
    run: (text, { principal, signal }) => review(text, { principal, signal }),
  }),
);
```

Mount at the root. Supply your verifier and return a stable unique principal or `undefined`. Return text, a promise of text, or an async iterable of text chunks from `run`. Honor the abort signal and scope any history to the authenticated principal. A fresh agent per call prevents a stateful instance from sharing conversation history between callers. The router advertises plain text, streaming, JSON-RPC at `/a2a` and HTTP+JSON at `/a2a/rest`. Each message starts a new task. Continue in the same context with a new message. The default in-memory task store is for short-lived services. Supply an owner-scoped `taskStore` with retention for production. Enforce rate limits and deadlines at the host.

For a protected service, pin the trusted endpoint before supplying a token.

```ts
const reviewer = await connectA2A('https://review.example', {
  auth: { endpoint: 'https://review.example/a2a', token: () => getAccessToken() },
});
```

Only use trusted, application-configured origins. Discovery is anonymous, redirects are disabled, and HTTP is limited to loopback. Use a trusted fetch implementation and enforce outbound network policy on the host. The card cannot redirect a credential to another endpoint.
