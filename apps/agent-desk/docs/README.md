# Robota Desk

Anyone makes an AI agent that answers for them from knowledge they give it, and shares it by link or embeds it on a site. The server here is a Cloudflare Worker plus one SQLite-backed Durable Object; every answer is a run on the hosted Robota platform, reached through its public HTTP API with a project key. The pages are built from `src/web`.

See [SPEC.md](SPEC.md) for what the server guarantees and why.

## Run locally

```bash
pnpm --filter robota-agent-desk build          # the pages, into dist/web
cd apps/agent-desk
npx wrangler@4.171.0 dev --port 8797 --local-upstream localhost:8797 \
  --var SESSION_SECRET:<32 or more characters> \
  --var PLATFORM_KEY:<a project key> \
  --var DEV_SHOW_CODES:1
```

Without `--local-upstream` wrangler shows the Worker the deployed hostname instead of `localhost`. With `DEV_SHOW_CODES` set to `1`, a sign-in code is printed to the Worker's console instead of mailed, and only for a request to `localhost`, `127.0.0.1` or `[::1]`. Other mail is simulated by wrangler, which writes it to a file it names in the console. Data lives in the local Durable Object storage under `.wrangler/`.

Checks: `pnpm test` (rules over `node:sqlite` and a stand-in platform), `pnpm typecheck`, `pnpm lint`.

The link preview images `src/web/public/og-en.png` and `og-ko.png` show the front page's headline as a picture: a new headline needs new ones.

## Deploy

```bash
node scripts/deliver.mjs --env=staging       # then --env=production
```

It needs a clean checkout and a wrangler login (or `CLOUDFLARE_API_TOKEN`). Before anything is built it reads the live store's schema version from `/api/health` and refuses a commit whose schema is older, since a delivery never takes a store back; a live site that does not answer or names no schema does not stop it. The check belongs to the commit being delivered, so nothing stops a commit from before it existed: deliver such a commit again only if its `SCHEMA_VERSION` is the live one. It builds the pages, deploys with the commit in the deployment message, checks `/api/health`, and, when the live page names a guide agent, runs one real visitor turn with it that must end with a reply. Without a guide agent it checks health only and says so. Staging answers with the staging platform, whose executors use stand-ins, so a rehearsal spends no model budget.

## Secrets and variables

Secrets are set with `wrangler secret put <NAME> [--env staging]`:

| Name             | What                                                                         |
| ---------------- | ---------------------------------------------------------------------------- |
| `PLATFORM_KEY`   | A project key of the hosted platform; the only credential the service holds. |
| `SESSION_SECRET` | At least 32 characters; signs sign-in codes and session tokens.              |
| `OPERATOR_TOKEN` | Optional; lets the operator take an agent down. Without it the route is off. |

Variables in `wrangler.jsonc`: `PLATFORM_URL`, `PUBLIC_URL`, `MAIL_FROM` (must be an allowed sender of the mail binding), `OPERATOR_EMAIL` (where abuse reports go), and `GUIDE_AGENTS`, the agents the landing page talks to as space-separated `locale:slug` pairs (empty for none). Without a valid `SESSION_SECRET` every API route answers 503 and logs that it is not configured.

## Operate

Take an agent down (it stays visible to its owner as suspended, and visitors get a not-found page):

```bash
curl -X POST https://desk.robota.io/api/operator/agents/<slug> \
  -H "authorization: Bearer $OPERATOR_TOKEN" -H "content-type: application/json" \
  -d '{"suspended": true}'
```

Send `{"suspended": false}` to bring it back. The slug is the last part of the agent's public address.

To take down every agent of that agent's owner, and any they publish later, add `"owner": true`: `{"suspended": true, "owner": true}`. It is lifted the same way, with `{"suspended": false, "owner": true}`; an agent taken down by itself stays down until lifted by itself. Taking an owner down lasts as long as their account: deleting the account and signing up again starts anew, so a returning abuser has to be taken down again.

Abuse reports arrive as mail at `OPERATOR_EMAIL`, at most ten a day for each agent.

Data lives in one Durable Object (`DeskData`) in the Cloudflare account. A daily alarm deletes conversations past `LIMITS.conversationDays`, expired codes and sessions, and old counters. Messages left for an owner stay until the owner deletes them. Deleting an account removes everything the service holds from it in one step; the platform keeps its own copy of each run for as long as it keeps runs.

Logs name what happened by code only; they never hold an address, a visitor's words, a code or a key.
