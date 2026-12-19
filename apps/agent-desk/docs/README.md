# Robota Front Desk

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

The link preview images `src/web/public/og-en.png` and `og-ko.png` show the service's name and the front page's headline as a picture: a new name or headline needs new ones.

## Deploy

```bash
node scripts/deliver.mjs --env=staging       # then --env=production
```

It needs a clean checkout and a wrangler login (or `CLOUDFLARE_API_TOKEN`). Before anything is built it reads the live store's schema version from `/api/health` and refuses a commit whose schema is older, since a delivery never takes a store back; a live site that names no schema does not stop it, nor does one that does not answer, unless the service answers at its former address (below). The check belongs to the commit being delivered, so nothing stops a commit from before it existed: deliver such a commit again only if its `SCHEMA_VERSION` is the live one. It builds the pages, deploys with the commit in the deployment message, checks `/api/health`, and, when the live page names a guide agent, runs one real visitor turn with it that must end with a reply. Without a guide agent it checks health only and says so. Staging answers with the staging platform, whose executors use stand-ins, so a rehearsal spends no model budget.

## Giving the service a new address

Attach first, deliver after:

1. In one commit, put the new hostname first in `routes`, keep the former one beside it, and set `PUBLIC_URL`, `FORMER_HOST` and the production entry of `scripts/deliver.mjs`.
2. Before that commit is delivered, attach the hostname to the Worker that is live, from a checkout of the commit: `pnpm --filter robota-agent-desk build`, because wrangler refuses to run without the built pages, then `npx --yes wrangler@4.171.0 triggers deploy` in `apps/agent-desk`. It applies the routes alone; the live code and variables stay as they are.
3. When `https://<new hostname>/api/health` answers, let the commit be delivered, and no other one in between: the configuration before it does not list the new hostname and may detach it again.

The other way round, the former address leads people to a name that does not exist yet, and a network that has once been told so may remember it for half an hour. The delivery also reads the live schema at the new address: when nothing answers there and the former address does, it stops before it changes anything.

## The former address

The service was called Robota Desk and lived at `desk.robota.io`, a hostname that goes to another service. Until then production answers at both: at the former one the API, `/embed.js`, the built files and the frame of an embedded button (`/a/<slug>?embed=1`) are answered in place, and every other page leads to the same path at `PUBLIC_URL` with a 302 that is not to be remembered.

Whoever takes the hostname over keeps what was given out working: it redirects `/embed.js` and `/a/*`, with their query, to the same path at `PUBLIC_URL`, and `/og-en.png` and `/og-ko.png`, which link previews name. Browsers ask for the script anew with every page, so leave days between the two steps: a page still open from before the first one holds a script that does not hear a chat at the new address, and its visitor closes the chat with the website's button. A website whose content security policy names `desk.robota.io` needs the new address in `script-src` and `frame-src` before that, or its button goes. Names left in browsers there are not to be used again: the cookie `__Host-desk_session` and the storage keys that begin with `desk-`. Then take the hostname out of `routes` and `FORMER_HOST` out of `vars` here in the same commit, with the `former` site in `scripts/deliver.mjs`, because a delivery takes every hostname in `routes` back from whichever Worker holds it.

To see both locally, run the Worker as above with `--local-protocol https`, without `--local-upstream`, and with a configuration whose `routes` are empty, so that it sees the hostname that was asked for; then `--var PUBLIC_URL:https://frontdesk.localhost:8797 --var FORMER_HOST:desk.localhost`.

## Secrets and variables

Secrets are set with `wrangler secret put <NAME> [--env staging]`:

| Name             | What                                                                         |
| ---------------- | ---------------------------------------------------------------------------- |
| `PLATFORM_KEY`   | A project key of the hosted platform; the only credential the service holds. |
| `SESSION_SECRET` | At least 32 characters; signs sign-in codes and session tokens.              |
| `OPERATOR_TOKEN` | Optional; enables the operator routes below. Without it they do not exist.   |

Variables in `wrangler.jsonc`: `PLATFORM_URL`, `PUBLIC_URL`, `FORMER_HOST` (the hostname the service had before, below), `MAIL_FROM` (must be an allowed sender of the mail binding), `OPERATOR_EMAIL` (where abuse reports go), `GUIDE_AGENTS`, the agents the landing page talks to as space-separated `locale:slug` pairs (empty for none), `SIGN_UP` (`open` or `closed`), and `DAILY_UNITS`, what the platform project's day is worth in units (`3500000` in production, `1200000` in staging). Without a valid `SESSION_SECRET` every API route answers 503 and logs that it is not configured.

## Operate

Every commit on `main` delivers the service. A change made by hand (a restore, a takedown by a request to the operator routes does not count) lasts only until the next delivery, which puts the committed code and configuration back: do a lasting change in a commit, and expect a hand-made one to be undone.

All operator routes need `authorization: Bearer $OPERATOR_TOKEN` and do not exist without the secret. In the examples `H` stands for `-H "authorization: Bearer $OPERATOR_TOKEN" -H "content-type: application/json"` and `D` for `https://frontdesk.robota.io`.

| Route                                                                   | What                                                                                            |
| ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `POST /api/operator/agents/<slug>` `{"suspended": true}`                | Takes an agent down; `false` brings it back.                                                    |
| `POST /api/operator/agents/<slug>` `{"suspended": true, "owner": true}` | Takes down every agent of that agent's owner and any published later.                           |
| `POST /api/operator/owners/<ownerId>` `{"suspended": true}`             | The same by the owner's id, also when the agent is already deleted.                             |
| `GET /api/operator/reports?agent=<slug>&before=<cursor>`                | Reports, newest first, fifty a page, of one agent when named; `next` is the cursor of the next. |
| `GET /api/operator/agents/<slug>/conversations?from=<time>&to=<time>`   | The conversations of an agent in a time (ISO times), at most fifty.                             |
| `GET /api/operator/agents/<slug>/conversations/<id>`                    | One conversation in full.                                                                       |
| `DELETE /api/operator/agents/<slug>/conversations/<id>`                 | Deletes it, with what was left in it.                                                           |
| `POST /api/operator/restore` `{"to": "<ISO time>", "confirm": "..."}`   | Puts all data back as it was at a time (below).                                                 |
| `POST /api/operator/restore` `{"undo": "<bookmark>", "confirm": "..."}` | Takes a restore back by the bookmark it answered with (below).                                  |

```bash
curl -X POST $D/api/operator/agents/<slug> $H -d '{"suspended": true}'
curl -X POST $D/api/operator/owners/<ownerId> $H -d '{"suspended": true}'
curl $D/api/operator/reports $H
curl "$D/api/operator/agents/<slug>/conversations?from=2026-12-19T10:00:00Z&to=2026-12-19T11:00:00Z" $H
curl -X DELETE $D/api/operator/agents/<slug>/conversations/<id> $H
```

A taken-down agent stays visible to its owner as suspended, and visitors get a not-found page. A taken-down owner cannot use the try-out either. An agent taken down by itself stays down until lifted by itself. Taking an owner down outlives their account: it is kept under the digest of the address, so deleting the account and signing up again does not lift it; lift it with the owner's id (`POST /api/operator/owners/<ownerId>` with `"suspended": false`).

### Acting on a report

A report is kept for a year as it was made, with the agent's name, greeting, address and the owner's id, whatever happens to the agent afterwards; mail about it goes to `OPERATOR_EMAIL`, at most ten a day for each agent, and names the owner's id. To act: read it (`GET /api/operator/reports`), look at the agent's page, take the agent down by its address or the owner by the id, and for a visitor's request to read or delete what they said, find the conversation by address and time and read or delete it. A report is accepted for an agent that is public or stopped being public (unpublished, taken down or deleted) in the last thirty days; for a deleted agent its address, name, greeting and owner's id are kept those thirty days, so it can still be reported and its owner taken down. One network may keep three reports a day for an agent and twenty over all agents, and only the first of them for an agent is mailed; the last mail of the day for an agent says that more wait in the list (`GET /api/operator/reports?agent=<slug>`).

### When the budget changes

The service refuses a network once the turns it caused used 15 % of `DAILY_UNITS` in a day, and the agents of one owner together once they used 40 %, so one network alone cannot silence an owner. A turn counts when it is spent, not when somebody reads its end: it holds back an estimate when it begins (at most 8,000 units), adds what the next model call reads each time search results are handed over, and at the end the units the platform reports replace the sum, also downwards. The shares are checked again at every search. Past a share, whoever was let in still gets a first search, of at most 12,000 characters; a further one gets only a line that enough was read, and is recorded without a source; an agent that goes on after that is stopped with the limit it ran into, though a first card is still shown and what the visitor decided about it is carried out. Turns begun together can therefore still pass a share, by little more than `OVERRUN_UNIT_SHARE` of the day: from there on a turn that has read nothing yet is stopped and its message given back, and one that has gets no more passages. The store asks this again in the step that counts them, so turns read at the same moment cannot pass it together. A turn nobody reads keeps its hold and is settled by a round that one request in a minute claims in the store (for turns two minutes old, those tried longest ago first, leaving out turns that wait for a card still valid). To raise the budget, raise the monthly ceiling of the provider key first, then the project's daily limit on the platform, then `DAILY_UNITS` of that environment in `wrangler.jsonc` to the same number. Choose a number whose full days stay under the ceiling for a month of 31 days, together with what members and the platform's other projects may use: the platform counts their day for each capability separately. One answer also reads at most 24,000 characters of search results over all its searches (`SEARCH_CHARS_PER_ANSWER`), and the shares are `NETWORK_UNIT_SHARE` and `OWNER_UNIT_SHARE` in the store; change those in a commit if the shares should differ.

### Closing sign-up

Set `SIGN_UP` to `closed` (in `wrangler.jsonc`, in a commit) to stop new accounts: whoever has an account signs in as before, an address without one is answered the same but gets no code, and `GET /api/session` says `signUp: false` so the pages can say so. `open` or nothing opens it again.

### Restoring the data

`DeskData` is the only copy of the data, and a point-in-time restore is the way back from a mistake: the platform keeps thirty days. The route asks twice, so a slip does nothing: sent with only `to`, it answers with the exact `confirm` words and changes nothing; sent again with them it restores all data to that time and answers with `undo`, the bookmark that goes back to the state just before. The time must be in the past, at least a minute ago and within thirty days. The restore takes hold when the object restarts a moment after the answer; counts, sessions and conversations are as they were then, so everyone signed in after that time is signed out. Once the store has taken the new schema, the way back from a delivery is a new commit that keeps it, not an earlier commit: a delivery never takes a store back. A restore lands up to about ten seconds before the time asked for (measured on the platform's staging); a time just past has no mark yet and changes nothing, which is why the route wants it at least a minute old.

Keep the `undo` bookmark: it is the only way to take the restore back, with the same two steps (`{"undo": "<bookmark>"}` answers the exact `confirm` words, then the request again with them restores). A restore also lifts every takedown made after that time and brings back what was deleted after it (agents, accounts, conversations), so take down again what must stay down and tell whoever deleted something to do it again.

### Data and logs

Data lives in one Durable Object (`DeskData`) in the Cloudflare account. A daily alarm deletes conversations past `LIMITS.conversationDays`, expired codes and sessions, reports after a year, and every count kept per network or under a digest of an address after two days. Messages left for an owner stay until the owner deletes them. Deleting an account removes everything the service holds from it in one step except the counts of the day under the digest of the address (so signing up again starts nothing anew) reports, which keep the agent as it was, and for thirty days the address, name, greeting and owner of a deleted agent; the platform keeps its own copy of each run for as long as it keeps runs.

What the code logs names what happened by code only: never an address, a visitor's words, a code or a key. Cloudflare's own request log, which the code cannot shape, holds each request's address and path, and a path holds a conversation's or a turn's id; the configuration turns off invocation logs (`observability.logs.invocation_logs`) so the request log is not kept. Turn it on again only for a search for a fault, and turn it off after.
