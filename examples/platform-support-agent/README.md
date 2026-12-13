# Kiln & Co. support — an agent product built on the Robota platform

The support desk of a small ceramics shop that does not exist. A customer chats with an AI agent that
searches the catalog, checks stock, looks up orders and starts returns. The agent runs on the Robota
platform; the shop owns no model and no provider account. It is live at
[agent-demo.robota.io](https://agent-demo.robota.io).

```
browser ──/api/*──▶ shop Worker ──project key──▶ api.robota.io ──▶ executor: the agent loop
                     │   ▲                                          │      │
                     │   └──── run waits: order tools (functions) ◀─┘      │
                     └──/mcp── catalog tools over MCP ◀────────────────────┘
```

## What it shows

- **The platform runs the agent loop.** One message is one `agent.run@1` run: the model reasons, calls
  tools, reads the results and goes on until it answers. The next message names the last answered run
  as `previousRunId`, so the agent remembers the conversation.
- **Two kinds of tools, by where the data should live.**
  - The public catalog and policies are an **MCP server** this Worker serves at `/mcp`
    ([`src/mcp.ts`](src/mcp.ts)). It is registered once in the platform project as the `catalog`
    **connection**, with its token stored write-only; a run only names it in `connections`, and the
    platform connects and calls those tools itself.
  - The MCP server is protected the way the MCP authorization spec describes
    ([`src/oauth.ts`](src/oauth.ts)): it points clients to the shop's own authorization server, which
    knows clients by a client ID metadata document or a dynamic registration, asks a person to consent,
    requires PKCE, uses each code once and rotates refresh tokens. Any MCP client that follows the spec
    can sign in; the static `MCP_TOKEN` keeps working for a connection that sends a header.
  - Orders are **function tools** ([`src/shop.ts`](src/shop.ts)). When the agent calls one, the run
    stops as `requires_action`; this Worker runs the tool over its own records and answers with
    `POST /v1/runs/:id/answer`. Order data is read only where it lives, and only results leave.
- **People approve changes.** `start_return` changes something, so the Worker does not run it on its
  own: the page shows an approval card, and only an approval runs it. Declining is answered to the agent
  as declined. Reading tools run as soon as the agent asks.
- **Every step is visible.** The page reads the run with short waits and shows each tool call as it
  happens, with where it ran (the shop's server or MCP) and what came back.
- **The platform's public contract is enough.** [`src/platform.ts`](src/platform.ts) is a few `fetch`
  calls; no SDK. The key stays in the Worker; the page only talks to `/api/*`.
- **Bounded cost.** Instructions, tools and limits are set on the server (`maxModelCalls`, output tokens,
  message size); writes need the page's own origin; a per-visitor rate limit sits at the edge; the
  project's limits on the platform are the hard cap.

## Build the same thing

1. Sign up at [console.robota.io](https://console.robota.io), create a project and issue a key.
2. Create the KV namespace for returns and put its id in [`wrangler.jsonc`](wrangler.jsonc):

   ```bash
   npx wrangler@4 kv namespace create SUPPORT_AGENT_RETURNS
   ```

3. Store the secrets: the project key, and a random token the platform presents to your MCP server:

   ```bash
   npx wrangler@4 secret put PLATFORM_KEY
   ```

   ```bash
   npx wrangler@4 secret put MCP_TOKEN
   ```

   ```bash
   npx wrangler@4 secret put OAUTH_SECRET
   ```

   `OAUTH_SECRET` signs the sign-in's client ids, codes and tokens; without it the MCP server accepts
   only `MCP_TOKEN`.

   Nothing needs a copy of these three: after a leak, issue a new project key and revoke the old one,
   write fresh random values for the other two, and update the connection that presents `MCP_TOKEN`.

4. Change the hostname in `wrangler.jsonc` to one in your own Cloudflare zone, then deploy:

   ```bash
   npx wrangler@4 deploy
   ```

5. In the console, open the project's **Connections** tab and add an MCP server named `catalog`: the
   URL is `https://<your host>/mcp`, and the header `authorization` is `Bearer <MCP_TOKEN>`; leave
   Approval at `never`, since this site approves only order changes. **Test**
   lists the three catalog tools when the platform can reach it. The same works over the API with
   `PUT /v1/projects/:projectId/connections/catalog`.

   Instead of copying a token, the connection can sign in: choose Sign-in `oauth`, save, and press
   **Sign in**. The console sends you to this site's consent page, and the platform keeps and refreshes
   the tokens itself.

   A service may instead issue the platform a client id with a secret. This site does that when the
   Worker secret `REGISTERED_CLIENT_SECRET` is set: the client id is `robota-platform`, and the
   addresses it may return to are `REGISTERED_CLIENT_REDIRECTS` in `wrangler.jsonc`. Put the client id
   in the connection's Client id and the secret as its `oauth_client_secret`; the platform keeps the
   secret where only its executor reads it, and finishes each sign-in in a short `mcp.sign-in@1` run.

For a local run (`npx wrangler@4 dev`), put `PLATFORM_KEY` and `MCP_TOKEN` in `.dev.vars` (ignored by
git); the platform reaches the MCP server over the internet, so the connection keeps pointing at a
deployed copy.

## Check it

```bash
pnpm test        # tools, the MCP server, and the Worker routes against a stand-in platform
pnpm typecheck   # the Worker, and the browser script through its JSDoc types
```

## Files

| Path                                 | What it is                                                            |
| ------------------------------------ | --------------------------------------------------------------------- |
| [`src/shop.ts`](src/shop.ts)         | The made-up shop: catalog, orders, policies and the tools over them   |
| [`src/mcp.ts`](src/mcp.ts)           | The shop's MCP server for the catalog tools                           |
| [`src/oauth.ts`](src/oauth.ts)       | The authorization server MCP clients sign in through                  |
| [`src/agent.ts`](src/agent.ts)       | The agent's instructions and tools, and how its tool calls are served |
| [`src/worker.ts`](src/worker.ts)     | Routes, origin and rate checks, approvals, refusals                   |
| [`src/platform.ts`](src/platform.ts) | The platform calls, in plain `fetch`                                  |
| [`public/app.js`](public/app.js)     | The chat: live steps, approvals, resume, conversation memory          |
