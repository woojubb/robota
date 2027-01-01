# Running the assistant

A Cloudflare Worker with two kinds of SQLite-backed Durable Objects: one `Directory` for who there is, and one
`Person` for everything of each person. Every answer is a run on the hosted Robota platform, reached through
its public HTTP API with a project key. What the service promises is in [SPEC.md](SPEC.md).

## Current information in chat

Ask a question such as “How late is the museum open on Wednesday?” and name the museum in
the conversation. Desk can check the web on its own and show sources below the answer.
Follow up with “How much is admission now?” in the same thread. A calculation or greeting
needs no search. Ask to stay offline to request an answer without a lookup.

This uses the platform project's web access and shared lookup allowance. The separate
temporary viewer is disabled by default. Its credentials never enable agent searches.

## Finding a past message

In Conversation, choose the magnifying glass **Find in conversation**, enter a phrase and press Enter.
Choose a result to open and highlight the original message. Escape closes the search.
Desk searches your account's conversation, including messages outside the loaded page, and shows up to
20 recent matches. It leaves out removed messages, messages excluded from recall and questions still
waiting for an answer. The search does not send a prompt to the model or save the query.

To follow up, choose the calendar beside your original message. Desk opens **Add to the agenda**
with your words as an editable reminder. Shorten a long request yourself so the important part
survives. To check something each weekday, choose **Look it up for me**, set the day and time,
and choose **Every weekday** under **Repeat**. Review the title and time before choosing **Save**.
**Cancel** leaves the agenda and conversation unchanged.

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

Every commit on `main` delivers the assistant to staging and production through the Platform delivery workflow. The delivery checks health and compares the served app and its entry assets with the build on the checking edge. Without `CHECK_TOKEN` it does not open a conversation. The first production takeover requires the strict manual check in **Opening** below. By hand, from a clean checkout with a wrangler login:

```bash
node scripts/deliver.mjs --env=staging         # then --env=production; --dry-run beside it delivers nothing
```

It stops before it changes anything when the Worker lacks a secret, and refuses a commit whose tables are
older than those the live objects hold: an object is never taken back.
If the directory has tables from newer code, `/api/health` answers 503 and nobody can sign in until code that
understands those tables is delivered.
After a change of the tables the way back is a new commit that keeps them. An undone delivery to a commit from
before the opening gives `desk.robota.io` back to the visitor service: reminders and mails go on, but nobody
can open the assistant until the hostname is taken again (**Undo** in
[the server's runbook](../../agent-server/docs/README.md)). With `CHECK_TOKEN` in the
environment the live site then has to answer a message and to speak a reminder by itself, which takes up to
two minutes; without it only `/api/health` is read, and the last line says so. For acceptance, set
`REQUIRE_LIVE_ANSWER=1`: delivery refuses to start without a local `CHECK_TOKEN` and fails if the site has no
room to answer. The routine delivery check can still report that the day is full after verifying a reminder.

Staging has its own data on its own hostname and runs on the **production** platform with a small project of
its own, because the staging platform answers with stand-ins and nobody could try a conversation there.
It has no `POST` mail binding, so an approved letter cannot arrive there; after retries its receipt must say
that it was not sent. Check actual receipt at the production address with a controlled inbox.

## Opening

The assistant's production address is `desk.robota.io`; the visitor service (`apps/agent-desk`) lives at `frontdesk.robota.io`. The first opening transfers the former hostname in one commit: it enables the assistant's staging and production delivery jobs, removes Front Desk's former route and `FORMER_HOST`, reinstates its former-address delivery check, adds the assistant health check to the hourly canary, and names the assistant on the Platform console. Take the hostname over in this order:

1. The visitor service already answers at both hostnames in production: `https://frontdesk.robota.io/api/health`
   answers, and `https://desk.robota.io/terms` leads there.
2. The secrets are set, in `apps/assistant`: `npx --yes wrangler@4.171.0 secret put <NAME> --env ''` for each of
   the table below. For a new Worker, the first secret offers to create it before it has a hostname.
3. No delivery is running or queued (`gh run list --workflow platform-deliver.yml --limit 5`), and nothing else
   goes to `main` until step 5 is through: what `main` delivers until then takes the hostname back.
4. From a clean checkout of the commit that goes to `main`, with `CHECK_TOKEN` in the environment:
   `REQUIRE_LIVE_ANSWER=1 node scripts/deliver.mjs --env=production`. Wrangler asks before it takes the hostname from the visitor
   service. From here on everybody can sign up.
5. The commit goes to `main`. Its delivery ends with the visitor service letting go of the hostname, which it
   does only when `https://desk.robota.io/embed.js` leads to `https://frontdesk.robota.io/embed.js`.

**The way back, before step 5:** from a checkout of `main`, `pnpm --filter robota-agent-desk build`, then
`npx --yes wrangler@4.171.0 triggers deploy --env ''` in `apps/agent-desk`. The visitor service has both hostnames
again, and the assistant keeps its data and runs on where nobody can open it. **After step 5** undo the delivery
and nothing by hand (**Undo** in [the server's runbook](../../agent-server/docs/README.md)): it gives the hostname
back by itself.

## Browser views in a conversation

Choose **Settings → Public web browsing → Browser server** before starting a task. The managed
service is the default. Everyone signed in to hosted Desk can choose **Linux · Test**. This sends the public
page URL, document, checked assets and browser interactions to the operator's test server. The
choice follows the account on other devices. It does not move the conversation, model execution,
search service or private sign-in tabs. Check the server shown by the composer before sending.
Each public browser task uses a separate container. The production service permits up to three
managed browser containers or ten on the Linux host. These are upper bounds for each host.
A busy or offline server never moves browser work to another server. If test access ends,
select the managed service explicitly to resume public browsing.

Operators should verify the isolated renderer and the platform's test route before enabling this
choice. Configure the matching server-only grant in `TEST_BROWSER_ACCESS`. Without a valid
grant no account can select Linux. Set `TEST_BROWSER_AUDIENCE` separately in each environment.

| Setting | Who can select Linux |
|---|---|
| `signed-in` | All signed-in accounts, as configured in production. Each person must opt in. |
| Omitted | Only exact opaque end user IDs in the comma-separated `TEST_BROWSER_USERS` list. The `delivery-check` entry names the reserved check account. Wildcards do not expand the list. |
| `off` or any other value | Nobody, including listed accounts. |

Keep identifiers and the grant out of public configuration. To restrict access, remove the audience
setting and check the list, or set `off` to pause all test access. Let previously accepted runs finish
or stop them separately. Keep the current profile schema and saved preferences intact.

Ask to see a public HTTPS page or to follow a link on it. Desk can also search for the page first.
Two page views per answer are shared with ordinary page reading. For a visual request like
`Look at https://www.iana.org/ and click Domain Names`, Desk shows a notice as you type.
The model can inspect the latest screenshot of the isolated public page and choose one of
its visible links or non-form buttons. A click uses the same tab. A link destination loads
in a fresh view after the usual address checks. A changed, unavailable or expired control
cannot be clicked. Opening and clicking use both views. After a successful click, the next
model call compares the before and after screenshots. The extra copy of the first image
counts toward usage. Later calls do not replay these images. Choose **Previous** to see
the click location and **Next** for the result. The AI cannot see your device screen.
Other browser actions start a fresh view. Inline scripts and selected scripts from the same site can run offline. Sites
that need external scripts, live data or a signed-in browser may show an incomplete view.
For an explicit site search, try `Search "gardens" on https://www.example.org/` with the
actual address. Only a single visible, empty GET search field on that page qualifies. The
quoted term goes to the site in the URL. Opening the page and searching use both views and
one search. A site-specific request cannot fall back to a separate search provider. Ordinary questions can still trigger web search with no special wording.

For sign-in, checkout or private forms, type a single public HTTPS address in an unsent draft
and choose **Continue in my browser**. Review the exact address before opening a new tab.
This also works from a sent message or an eligible preview. Existing site sessions may apply.
Enter private information and confirm the final action on the original site. Desk cannot see
the new tab, verify success or inherit its cookies. Do not paste private URLs or secrets into Desk.

Use the previous and next buttons to inspect the steps or enlarge the screenshot. Previews expire
within five minutes, earlier if the conversation changes or the service restarts. Platform run
records can include screenshots until deletion. Named connections and scheduled turns do not get
the browser.

### Read a result together

Ask for today's fortune on the supported search portal. Mention love if you want the relationship
section. The reply offers a fixed public search. Your words and profile stay out of that address.
You can enter the date directly on the site or reply in chat with just a date like
`2000-02-29`. A short follow-up such as "do it for me" keeps the current request. The date
message stays in your chat. To share the date, choose the button showing it on the latest reply.
Desk opens the site and tries to select that date once. The site and its scripts can see the
selection before submission. A new topic or a wait of 30 minutes ends the offer.

Check the date and calendar, choose the remaining details and submit the form yourself.
If Desk cannot confirm the selection, set the date directly. Scroll the result into view and
move personal details off screen. Use the reading button to share the current tab image with AI.
Only the requested section is interpreted. If it is missing, show that part of the result and try
again. The explanation is temporary and stays out of conversation history and exports. Closing
the remote tab returns you to the card. An ordinary browser tab does not share its screen.

### Direct control and AI help

Choose **Remote control** beside a public link in the conversation, a preview or a draft.
Review the exact destination and start a temporary browser. This opens the address again in a
fresh profile. By default, Desk can load styles, images and scripts from other sites, follow
redirects and reach sign-in pages. This can include trackers. Check the address in the viewer
before entering anything. Project owners can limit new tabs to the starting hostname in Console
project settings. That can break styles or sign-in. Connections to other sites do not authorize
AI screen access there. Pop-ups, passkeys or sites that restrict remote access may require
**Continue in my browser**. The local tab and its cookies are never transferred.

Enter a goal and choose **Start AI** once. The assistant sees successive screenshots, follows
visible same-origin links and scrolls while the viewer stays open. **Take over** pauses new actions.
Wait for confirmation before typing. When the assistant encounters a password or verification
field it recognizes, it returns control. Sign in directly on the site, then choose **Resume AI**
to continue with the same goal and browser session. Keep secrets out of the goal. Check for visible
codes and sensitive content before starting or resuming because the model can see signed-in pages.
Forms, transactions, scripted controls and ambiguous choices need direct interaction.

For a single question, **Ask AI about this screen** produces a still for review. Review the marked
location before authorizing a single click. Both modes exclude main conversation history and tools.
A changed view, document, scroll position or lost session invalidates an action. If navigation cannot
be confirmed the tab closes. Check the site before repeating anything. Closing or hiding the dialog
ends access.

The native PRIVATE_BROWSER binding is separate from the public renderer. It requires no new API
secret. The live viewer URL authorizes control and must stay private. Its 60-second connection
window does not expire an established connection. The person object closes sessions within a
150-second lease and retries unconfirmed shutdowns. Idle browsers may close sooner. Recording is
disabled. Only opaque session and cleanup metadata survives restart. Request retirement uses the
usual run cleanup queue, including after interrupted dispatch. No image or URL goes into the Desk
database or shared polls. Platform request retention applies while deletion is pending.

At midnight UTC, the daily allowances renew for 12 browser starts per person and 40 per environment.
Desk checks the personal allowance before reserving shared capacity. A shared denial leaves the
personal counter unchanged. The shared reservation stays counted on cancellation. A browser start
counts against the person once acquisition is attempted, even if no viewer arrives.
Automatic steps and single-screen requests share 12 model observations per person per UTC day and
the existing model budget. The last
observation can report a result but cannot initiate another automatic move. Single-screen help is
also limited to three requests per session.
The browser provider counts browser time and concurrency across the account. Failed attempts and
delayed shutdown can also consume usage. Check the browser usage dashboard before raising limits.

Ship platform support for visualInput first. Verify a signed-in tab with a public page, a harmless
input, one approved capture and a marked click. Check a test login, direct takeover, automatic
navigation on the signed-in page, and termination. Schema 16 is additive. Do not
roll back the person store to an older schema. Keep the binding and shutdown logic available for
existing sessions when disabling new launches.

Roll out the platform and its containers before sending the optional browser field. Revert the Desk
opt-in first if needed. On a signed-in test account, ask to see a public page and follow one visible
link. Ask to click a visible link by position and verify the marker on the earlier view. Check a decoded frame while the answer is in progress and two distinct frames after it completes
without a reload. Verify navigation and expiry. A tab opened in the background must revalidate
the views when first shown. A deployment does not replace the code already running in an open tab.
A blocked address must produce no preview. Check that a second user's conversation stays separate.

## Verifying search before delivery

The Korean conversation suite uses the executor's web tool descriptions and fixture results.
The agent server tests use native Node fetch against a loopback gateway to check delivery,
redirect refusal and provider fallback. Both checks are independent of live subscriptions.
In a signed-in browser, ask a current public question without mentioning search. Check for
a lookup and relevant source links, then repeat with a follow-up. A simple calculation and
a request to stay offline should show no lookup or new sources.

Desk's tests and delivery preflight run the optional temporary search adapter with native fetch in workerd
using the Worker's compatibility date and flags. A synthetic provider checks the request and counts
each outbound attempt, including redirects. Missing execution and extra hops fail delivery even if
no search key is available. Keep the test runtime at least as new as the configured date.

This check uses a fixture token and cannot verify a real subscription. The live health and reminder
checks also do not exercise search or weather. For provider changes, record separate signed-in Desk
checks for observed time, forecast date and missing observations. If the temporary viewer is enabled,
check the result count and clearing on close. Keep queries, result bodies and credentials out of reports.

## Secrets and variables

Secrets are set with `wrangler secret put <NAME>` (`--env staging` for staging):

| Name               | What                                                                                         |
| ------------------ | -------------------------------------------------------------------------------------------- |
| `BRAVE_SEARCH_KEY` | Optional key for the signed-in viewer on this Worker. Also requires the variable `TEMPORARY_SEARCH=1`. |
| `PLATFORM_KEY`     | A key of the operator-created project that records Desk activity. Other projects can opt into web tools separately.    |
| `SESSION_SECRET`   | At least 32 characters; signs codes, sessions and the links that stop mails.                 |
| `PUSH_PRIVATE_KEY` | The private half of `PUSH_PUBLIC_KEY`. A new pair ends every browser's notifications.        |
| `CHECK_TOKEN`      | Opens a session of the one account made for the live check. Without it there is no such way. |

Variables stand in `wrangler.jsonc`. `VISITOR_DESK_URL` is where `/a/*`, `/embed.js`, `/app/agents/*` and
the preview pictures of the visitor service lead, which lived at this hostname before. `DAILY_UNITS` is what the platform project's day is worth: change both
together. Of it, what people ask for may use nine tenths; the rest is kept for what the assistant prepares.
`DAILY_SEARCHES` bounds the lookups of everybody together.

Two sending domains have to be set up for mail: one for sign-in codes (`CODES_FROM`) and one for reminders
and letters (`POST_FROM`), so that a complaint about a letter never keeps anybody out of their account.

## Operate

`GET /api/health` says which tables the live objects hold and how many people are waiting for something that
is more than ten minutes overdue (`late`). It should be 0; after opening the hourly canary (`apps/agent-server/scripts/canary.mjs`) reports anything else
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
