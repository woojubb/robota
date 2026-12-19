# Running the assistant

A Cloudflare Worker with two kinds of SQLite-backed Durable Objects: one `Directory` for who there is, and one
`Person` for everything of each person. Every answer is a run on the hosted Robota platform, reached through
its public HTTP API with a project key. What the service promises is in [SPEC.md](SPEC.md).

## Locally

```bash
pnpm --filter robota-assistant dev             # builds the pages and serves everything on port 8798
```

Secrets stand in `apps/assistant/.dev.vars`, which git ignores: `SESSION_SECRET` (32 or more characters),
`PLATFORM_KEY` (a project key), and `DEV_SHOW_CODES=1`, with which a sign-in code is printed to the console
instead of mailed, for a request to a loopback host only. Data lives under `.wrangler/`.

Checks: `pnpm test` (everything but the runtime itself, on Node's SQLite and a stand-in platform),
`pnpm typecheck`, `pnpm lint`.

## Deliver

Every commit on `main` is delivered. By hand, from a clean checkout with a wrangler login:

```bash
node scripts/deliver.mjs --env=staging         # then --env=production
```

It refuses a commit whose tables are older than those the live objects hold: an object is never taken back.
After a change of the tables the way back is a new commit that keeps them. An undone delivery to a commit from
before the opening gives `desk.robota.io` back to the visitor service: reminders and mails go on, but nobody
can open the assistant until the hostname is taken again (**Undo** in
[the server's runbook](../../agent-server/docs/README.md)). With `CHECK_TOKEN` in the
environment the live site then has to answer a message and to speak a reminder by itself, which takes up to
two minutes; without it only `/api/health` is read, and the last line says so.

Staging has its own data on its own hostname and runs on the **production** platform with a small project of
its own, because the staging platform answers with stand-ins and nobody could try a conversation there.

## Secrets and variables

Secrets are set with `wrangler secret put <NAME>` (`--env staging` for staging):

| Name               | What                                                                                         |
| ------------------ | -------------------------------------------------------------------------------------------- |
| `PLATFORM_KEY`     | A key of a platform project made by the operator; only such a project may search the web.    |
| `SESSION_SECRET`   | At least 32 characters; signs codes, sessions and the links that stop mails.                 |
| `PUSH_PRIVATE_KEY` | The private half of `PUSH_PUBLIC_KEY`. A new pair ends every browser's notifications.        |
| `CHECK_TOKEN`      | Opens a session of the one account made for the live check. Without it there is no such way. |

Variables stand in `wrangler.jsonc`. `VISITOR_DESK_URL` is where `/a/*`, `/embed.js` and the preview pictures
of the visitor service lead, which lived at this hostname before. `DAILY_UNITS` is what the platform project's day is worth: change both
together. Of it, what people ask for may use nine tenths; the rest is kept for what the assistant prepares.
`DAILY_SEARCHES` bounds the lookups of everybody together.

Two sending domains have to be set up for mail: one for sign-in codes (`CODES_FROM`) and one for reminders
and letters (`POST_FROM`), so that a complaint about a letter never keeps anybody out of their account.

## Operate

`GET /api/health` says which tables the live objects hold and how many people are waiting for something that
is more than ten minutes overdue (`late`). It should be 0; the hourly canary (`apps/agent-server/scripts/canary.mjs`) reports anything else
on the incidents issue. A cron job wakes overdue objects every five
minutes, so a number that stays says that their work fails: look for `stumbled` in the logs, which names the
part that failed and never the person.

**Closing sign-up:** `SIGN_UP` to `closed`, in a commit. Whoever has an account signs in as before; an address
without one gets the same answer and no code.

**When a day is used up**, messages wait and are answered by themselves the next day (days are UTC);
reminders go on, because they need no model.

**Restoring one person:** each object has its own point-in-time history of thirty days. There is no route for
it: restore through a commit that adds one for the case at hand, after asking the person, since it also brings
back what they deleted.

Logs name what happened by code: never a person, an address or words. The request log holds addresses and
paths, so it is switched off (`observability.logs.invocation_logs`).
