# Writing Desk — a website built on the Robota platform

A small writing tool (polish, summarize, translate, change tone, draft a reply) that owns no model and no
provider account. Every request runs through a project on the Robota platform, the way any product built on
it would. It is live at [desk.robota.io](https://desk.robota.io).

```
browser ──/api/*──▶ this site's Worker ──project key──▶ api.robota.io ──▶ executor (model)
          text + task          adds instructions,            limits, queue,
          never a key          caps size and cost            usage metering
```

## What it shows

- **The key stays on the server.** The page calls only this site's `/api/*`. The Worker holds the project
  key as a secret and is the only caller of the platform.
- **The public contract is enough.** [`src/platform.ts`](src/platform.ts) is four `fetch` calls against
  the documented HTTP API (`PUT /v1/runs/:id`, `GET /v1/runs/:id?wait=`, `POST /v1/runs/:id/cancel`,
  `GET /v1/usage`); no SDK is needed.
- **The product decides what a run is.** [`src/tasks.ts`](src/tasks.ts) turns a visitor's task into the
  `agent.turn@1` request: the instructions, the output budget and the input cap live on the server, and a
  submit with any other field is refused, so the site cannot be used as an open prompt endpoint.
- **Retries are free of double charges.** The browser picks the run id before the first request. Repeating
  a submit with the same id and body returns the original run, so a dropped connection can be retried, and
  a reload picks the run up where it was.
- **Progress is visible.** The page reads the run with short waits (`?wait=4`) to show queued, writing and
  done, offers cancel, and explains the slower first run while an idle executor starts.
- **Refusals become states a visitor can act on.** The platform answers "too many active runs" and "daily
  limit reached" with the same code; the Worker reads the project's usage to say which one it is.
- **Cost has a hard cap.** The project's own limits on the platform (concurrent runs and daily tokens) are
  the ceiling; a per-visitor rate limit at the edge and a same-origin check on writes keep one visitor from
  using it all.

## Build the same thing

1. Sign up at [console.robota.io](https://console.robota.io), create a project and issue a key.
2. Store the key as the Worker's secret:

   ```bash
   npx wrangler@4 secret put PLATFORM_KEY
   ```

3. Change the hostname in [`wrangler.jsonc`](wrangler.jsonc) to one in your own Cloudflare zone (or drop
   `routes` and set `"workers_dev": true`), then deploy:

   ```bash
   npx wrangler@4 deploy
   ```

To run it locally against the platform, put `PLATFORM_KEY=<your key>` in `.dev.vars` (ignored by git) and
run `npx wrangler@4 dev`.

## Check it

```bash
pnpm test        # Worker routes against a stand-in platform
pnpm typecheck   # the Worker, and the browser script through its JSDoc types
```

## Files

| Path                                 | What it is                                                       |
| ------------------------------------ | ---------------------------------------------------------------- |
| [`src/worker.ts`](src/worker.ts)     | The site's server: routes, same-origin and rate checks, refusals |
| [`src/tasks.ts`](src/tasks.ts)       | The tasks, their instructions and the submit validation          |
| [`src/platform.ts`](src/platform.ts) | The platform calls, in plain `fetch`                             |
| [`public/app.js`](public/app.js)     | The page: run lifecycle, retry, resume, cancel, history, quota   |
| [`public/_headers`](public/_headers) | Content security policy and other headers for the static files   |
