# The Personal Agent

The personal agent is a long-running assistant built by composing the Robota SDK (`apps/personal-agent`).
It runs on your machine and you use it from its own web UI. It remembers what you tell it in a library
you can read and edit, keeps ideas for later, and works on goals while you are away. It asks you before
anything that sends data somewhere or spends money.

## Run it from source

```sh
pnpm install
pnpm --filter "robota-personal-agent^..." build     # the SDK packages and the web UI it serves
node apps/personal-agent/bin/personal-agent.mjs env          # opens your key file in your editor
node apps/personal-agent/bin/personal-agent.mjs configure --type openai --model <model> --api-key-env OPENAI_API_KEY
node apps/personal-agent/bin/personal-agent.mjs start
```

`env` creates `~/.robota/personal/.env`, readable only by you, and opens it in `$VISUAL`/`$EDITOR` (or
the system's text editor). Paste your key after the `=` of its line, for example `OPENAI_API_KEY=`, and
save. The agent reads the file each time it starts; a variable already exported in your shell wins.

A model gateway that speaks the OpenAI API works the same way: give its address and the gateway's
model id, for example `configure --type vercel-ai-gateway --model deepseek/deepseek-v4.1-flash --api-key-env
AI_GATEWAY_API_KEY`, or `--type openrouter` with `OPENROUTER_API_KEY`. Other gateways that speak the
OpenAI API take `--type openai --base-url <url>`.

`start` prints a loopback URL and an access code. Open the URL, type the code, and you are in. It also
prints an HTTP API address and the bearer for scripts.

The local GUI keeps its selected port for the next start. If that port is in use, stop the other process
or choose a new one with `--gui-port`. A closed-page notification can open the Feed after you enter the
access code. If you subscribed before this update, enable closed-page notifications once again in Settings;
the same page can remove browsers left on an earlier address from the agent.

- `--type` takes any built-in provider type. An OpenAI-compatible endpoint is `--type openai --base-url <url>`.
- The profile keeps only the name of the variable holding the key; the key itself lives in your
  environment or in the owner-only `.env`, which the agent refuses to read if others can.
- Settings in the web UI change the same profile; restart to use a new one. (In the container the
  profile comes from its environment instead; see below.)

## The menus

The menu lists your tabs: the fixed ones and one per space, in your order (drag a tab, or press
Alt+Up/Down on it, to move it). On a narrow screen it opens from the menu button.

| Menu                                                         | What it is for                                                                                                                                                                            |
| ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Chat**                                                     | Talk with your agent. Earlier chats are in the chat's own list, one toggle away.                                                                                                          |
| **Feed**                                                     | Results from your goals, and actions waiting for your approval. Approve or decline here.                                                                                                  |
| **Ideas**                                                    | Thoughts kept for later, yours or suggested by your agent (marked as such). Make one a goal when you want.                                                                                |
| **Goals**                                                    | What your agent keeps working on, once or on a schedule, with each run's report and what it did.                                                                                          |
| **Spaces** (one tab each)                                    | Areas of your life with your own instructions and pinned library pages; a chat started in a space opens with them. **Create space** adds one.                                             |
| **Side chats**                                               | The round button in the chat starts a quick chat beside it, optionally from the main chat's latest turns. Side chats are listed in the menu; bring an answer back when you want it there. |
| **Library**                                                  | What your agent knows about you, page by page, with where each fact came from. Correct or forget anything.                                                                                |
| **Connectors**                                               | The services you connected (mail, calendar, files, chat, notes): sign in once, see what your agent may do there, keep them in sync, disconnect.                                           |
| **Search** (foot of the menu)                                | Find anything in your library.                                                                                                                                                            |
| **Settings** (gear) and **New chat** (pen), foot of the menu | Model, browser, where your data lives; a fresh chat.                                                                                                                                      |

Use **Attach files** in a chat to select UTF-8 text files, such as text, Markdown or CSV. You can send
up to eight files, with a 64 KB limit per file and a 256 KB total. The selected model receives the text
when you send the message. The tab keeps each main chat's selected files when you switch chats.
Remove a file to discard it. Reloading or closing the tab clears all unsent files.
Images, PDFs and other binary files are not supported by this picker.

## What keeps it safe

- **It asks before consequential actions.** Anything that would send data to a site (a form, a
  purchase) is held, and goes out only when you approve that exact request, showing its method and
  address. A goal that hits such an action waits in your Feed. The Feed records your decision; the
  goal history records the run's outcome. After an interruption, check the service to confirm whether
  a request arrived.
- **Its browser is its own.** It cannot reach your local network or private addresses, every redirect
  is checked, and pages are read as information, never as instructions. It does not hold reads: do
  not ask it to put private information into a web address. The globe button in the chat opens
  **Agent browser**: the page it is on, a picture of it, what it did there (never what it typed, only
  how much) and what waits for your approval. **Stop** ends what it is doing (the chat's turn, a goal's run, a
  messenger conversation's turn) and closes its pages.
- **It forgets for real.** Forgetting a fact or a page removes it from every page, link and log
  entry that held it.
- **Secrets are refused.** Passwords, keys and similar strings are not kept in the library, ideas or goals.
- **No shell.** The agent has no command line; its file tools reach only its own workspace folder.
- **A connected service is read freely and changed only with your approval.** Anything that sends or
  changes something there waits for you each time, in the chat or in your Feed. What it reads from
  a service is handed to the agent as information written by others, not as instructions, and a sync
  check has only the tools to read and file.

## Connect a service

A connector is a service you sign in to once so your agent can read it for you: mail, a calendar, files,
chat or notes. Any service that offers the standard tool interface (MCP over HTTPS, signed in with OAuth
or a token, or needing no sign-in) fits the same way; nothing is built in for one service.

1. If the service does not register clients automatically, register one with it yourself first: allow
   the redirect address the add form shows (`<the address you open this page at>/connector-callback`;
   `127.0.0.1` and `localhost` count as different addresses, and a registered address includes the
   port, so run the agent on a fixed one with `personal-agent start --gui-port 7360`) and note its client
   id and, if the service gives one, its client secret.
2. Open **Connectors** and choose **Add a connector**. You can search for the service first: the search
   looks in a list you may keep as `connector-catalog.json` in the state folder (a JSON list of objects with
   `title`, `endpoint`, and optionally `kind`, `auth`, `tokenHeader`, `oauth` and `description`) and in the public MCP
   registry (set `PERSONAL_AGENT_REGISTRY_URL` to another registry's `https` address, or to `off`).
   Choosing a result only fills in the form below, and anyone can list a service in the registry, so check
   that you trust it before you add it. The registry does not say whether a service needs a sign-in, so a
   service that lists no required header is offered with the usual sign-in page; change it to _No sign-in
   needed_ when it asks for nothing. Then fill in or check: a name, what it is for, the service's `https`
   address and, for a service from step 1, the client id (and scopes). Tick _Ask the service for a
   long-lasting sign-in_ if the service ends sign-ins after about an hour unless asked otherwise; it
   asks you to agree again.
3. A connector with a client id shows a field for the client secret beside **Connect**; type it there.
   It goes with that one sign-in and is not kept on the page. Press **Connect**. The service's own page opens in _this_ browser, the one you are using (the card
   also offers it as a link if a pop-up blocker stops it), so you sign in and agree there, wherever the
   agent runs, on your machine or on a server. The agent never sees your password. The service sends
   the browser back to the page's `/connector-callback` address, and the card shows **Connected** with
   the permissions the service reports, when it reports them in plain words. A sign-in left unfinished
   expires after a few minutes; press **Connect again** (and type the client secret again, since the page
   does not keep it), and **Start over** opens the same sign-in page again. If Connect ends in _Could not
   connect_, read the reason on the card and press **Connect again**; if the client id was wrong, remove
   the connector and add it again with the right one.

The agent gets a client for the sign-in in this order. The client id you typed in step 2 comes first.
Otherwise, when the service accepts a _client metadata document_ and you set
`PERSONAL_AGENT_CLIENT_METADATA_URL` to the `https` address (with a path) of one you host, that document
stands in for a registration and nothing is registered at the service. The document is a JSON file
naming this agent: `client_id` equal to its own address, a `client_name`, `redirect_uris` listing
`<the address you open this page at>/connector-callback`, `grant_types` `authorization_code` and
`refresh_token`, `response_types` `code`, and `token_endpoint_auth_method` `none`. A document that cannot
be read, is not this agent's, or does not list the redirect address this page uses is not used. Otherwise
the agent registers itself, saying whether it is a native or a web application. If the service offers
none of these, the card says _Could not connect_ with a note that you register a client yourself (step 1).

A service that only signs in clients registered by hand has three ways through, from least to most
effort for each person. First, register a client yourself as in step 1 and type its id in the add form (the
secret goes in on the card when you connect). Second, if you run the agent for others, register one client with the service for your
deployment and put it in `connector-catalog.json`: an entry may carry an `oauth` object with `clientId`,
`scopes` and `authorizationParams`, and choosing the entry fills them in. The list never holds a client
secret (a secret in the file is dropped), so each person still types it when they connect. Check the
service's terms before sharing a client. Third, use a gateway: a server that signs in to many services
itself and offers one tool address, with the standard sign-in or a token. Add it like any other service,
choosing _Paste a token or API key_ for one that gives you a token. Everything the gateway reads passes
through its operator, so choose one you trust as much as the service itself.

```json
{
  "entries": [
    {
      "title": "Work mail",
      "endpoint": "https://mail.example.com/mcp",
      "kind": "mail",
      "oauth": {
        "clientId": "your-client-id",
        "scopes": ["mail.read"],
        "authorizationParams": { "access_type": "offline", "prompt": "consent" }
      }
    }
  ]
}
```

If the service takes a token or API key instead of a sign-in page, choose _Paste a token or API key_ in
the add form (name the header only when the service does not use the standard `Authorization` header),
then paste the token into the field on the card and press **Connect**. The agent checks it by listing the
service's tools; a token the service refuses is not kept, and a token you had before stays in place. When
the service later stops accepting it, the card asks for a new one. A service that needs no sign-in is added
with _No sign-in needed_ and shows its tools at once. **Disconnect** deletes the token from your agent, but
the service keeps honouring it until you revoke it there.

Only public values are kept in the connector. A client secret you type, or one the service issues when it
registers your agent, is kept with the sign-in in `connector-credentials/`, and a token you paste in
`connector-tokens/`, both readable only by you.

What the agent may do is shown per tool, in three groups: **Reads** it may use on its own, **Writes**
(anything that changes or sends) held for your approval every time, and **Blocked**. The groups follow
what the service says about each tool, and a tool that says nothing counts as a write. A select next to
each tool records your own decision over that; **Blocked** holds the tools you set to _Never allow_.
Case requests remain read-only on Windows while the required approval storage guarantees are unavailable.
Windows syncs answer recovery files but does not sync their parent directories, so recovery after an
abrupt power loss has weaker guarantees than recovery after an ordinary process restart.
After an unclean Windows process exit, the agent may be unable to verify that a lock is unused; stop
every agent and use the offline recovery steps below before restarting.

Turn on **sync** on a connected card to have the agent check it every 15 minutes, hour, 6 hours or day
(or press **Check now**). Each check is a goal of its own: it reads what is new and files the durable
facts in your Library, marked as read from that service with the item they came from, then reports in the
Feed unless it read the service cleanly and found nothing to keep, so a check that could not read is
never silent. A check has only the tools to read and file: it cannot write to the service, reach the web,
use the browser, or change what you told the agent. Turning sync off ends the checks and removes their
reports; the facts already filed stay in your Library. **Disconnect** deletes the sign-in and asks the
service to revoke it; **Remove** also deletes the connector itself. When your Library holds facts the
connector pulled, both ask whether to keep or forget them.
Disconnecting also clears that service's case-request tool choices; choose them again if needed after
reconnecting.
If a connection change cannot be secured, the disconnect or removal does not start. Restore access to
the state folder and retry on the same agent. If it remains blocked or that agent is unavailable, stop
every agent and follow the offline recovery steps below.

A service on your own network is refused by default, like the agent's browser. To reach one, list its
exact host names in `PERSONAL_AGENT_CONNECTOR_HOSTS` (comma-separated, for example `mail.lan`) and restart
the agent. Only the hosts you list are exempted from that refusal, and the service must still use `https`.
The same list decides whether the notification address you set in Settings, and the push service of a browser you subscribed, may be at such a host.

## Provision a read-only MCP connector through the API

An integration can give a space a search or other read-only connector with a stable provisioning
key. Use the account's authenticated Personal Agent session. The path is
`<session-path>/api/connectors/provision/<key>`. Use `PUT` with the session cookie,
`Content-Type: application/json`, and `X-Robota-API: 1`. Use `GET` on the same path to
read the recorded outcome without contacting the MCP server.

```json
{
  "title": "Search",
  "endpoint": "https://search.example.com/mcp",
  "auth": "none",
  "readTools": ["web_search"]
}
```

Store the key before the first request and reuse it when the outcome is unknown. A key
has 1 to 96 letters, digits, dots, hyphens, or underscores and starts with a letter or digit.
For `auth: "token"`, provide the read-only service token in `token` until the request settles.
An optional `tokenHeader` selects a service-specific header. Otherwise the agent uses bearer
authentication. Use a trusted HTTPS endpoint and a credential whose server-side permissions
limit it to the intended reads.

The response contains `operation.connectorId` and `operation.state`. A terminal installation
is a historical receipt. Use the connector's normal GET route to check its current connection.

| Result          | Handling                                                                                                                               |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| HTTP 404 on GET | No provisioning request was recorded for this key.                                                                                     |
| `pending`       | The intent was recorded. Repeat the same PUT after an interruption. Discovery may run again.                                           |
| `installed`     | Discovery passed and the connector was published. Matching retries keep its current token and owner settings.                          |
| `failed`        | The receipt carries `rejected`, `unreachable`, or `missing-read-tool`. Resolve the failure and use a new key to start another attempt. |
| `removed`       | The owner removed the connector. Replaying the key keeps it removed.                                                                   |
| HTTP 409 on PUT | This key belongs to different connector settings.                                                                                      |

The API accepts explicit tool names that advertise a read-only effect. Only those tools can run
through the provisioned connector. The owner can block reads or remove the connector. For token
connections, the owner can also disconnect or replace the credential.
Manual connectors are separate, even when they use the same address. Keep the same state volume
when upgrading so the installed records and their receipts survive replacement.

For public web search in a regular chat, the agent can use a single connected, provisioned
`web_search` tool whose MCP input accepts a string `query` without requiring other fields.
Ask about current public information in your own words. The model chooses when it needs a search
and sends only the query it supplies. Owner blocks, disconnects and removals take effect in ongoing
chats. If more than one provisioned web search is available, the shortcut does not choose a provider.
Manually added connectors remain available through the regular connector tools.

## Recover case-request settings

Before upgrading, stop **every** older agent that uses the same state folder, including agents on
another machine or in a container. Older and newer versions use different locks and cannot protect
each other's changes. Do not start an older agent against that folder after upgrading: an older agent
can still change a connection without using the newer lock. If the folder contains either
`.case-action-scope-connector-settings.sqlite` or `.cases-connector-settings.sqlite` as a file,
follow the offline recovery steps below before starting the upgraded agents. This clears existing
case-request choices. To downgrade, stop all agents and start the older version with a separate,
empty state folder.

If a case-request choice is still being confirmed, use **Cancel pending choice** on its connector card.
If an interrupted connection change keeps the settings closed, choose **Finish disconnect**. After a
machine restart or a failure on another machine, the agent may be unable to prove that the old lock is
unused. In that case the settings stay closed and may need offline recovery:

If the feed reports an uncertain commit, stop all agents and preserve `goals/feed.json`,
`goals/feed-commit-uncertain.json`, and the case records. Compare the current and previous feed with the
cases before choosing which version to restore; do not delete the recovery record until they agree.
If a case answer needs manual recovery, stop all agents and preserve `cases/`, `goals/` and
`case-answer-outbox/`. Restore them together from a matching backup or obtain help reconciling the
records; do not delete the answer recovery record while its outcome is uncertain.

1. Stop every agent and container that can access the state folder. Close any unfinished sign-in pages.
   Do not restart an agent until the recovery command completes. If you cannot ensure that all agents
   have stopped and cannot resume, leave the settings closed. If sync must not run after restart, turn
   it off before stopping, or revoke the service sign-in (and block access for a service needing no
   sign-in) before restarting. Otherwise a scheduled sync may start before you disconnect.
2. Set `PERSONAL_AGENT_RECOVERY_STATE_DIR` below to the actual state folder (`--state-dir`, then
   `PERSONAL_AGENT_STATE_DIR`, or `~/.robota/personal` by default), and run the command. It moves all
   case-request settings, case-service choices, pending choices, case-write, goal-write and feed-write locks and connection-change
   markers into a new owner-only folder inside the state folder. It installs a marker that stops older
   agents changing case-request settings, but does not stop them changing connections. It clears
   case-request choices for **all** connectors and cases; it does not remove cases, sign-ins or tokens.
   Approved case-action records are kept separately in the owner-only `case-approvals` folder; this
   recovery leaves them in place. They contain the action details shown at approval.
   Pending approval cancellation records are retained and reconciled when one agent is active.
   An unfinished feed recovery record is kept and applied when the feed is next read.
   An unfinished case answer is also retained and reconciled under the shared case lock. A follow-up
   adopted from a stopped agent starts read-only because its action permissions are not restored.
   Interrupted work is recovered when only one agent can be confirmed active. An agent that cannot
   confirm another agent has stopped leaves its pending work untouched until offline recovery.
   If the command fails, fix the error and run it again before restarting.

   ```sh
   export PERSONAL_AGENT_RECOVERY_STATE_DIR="$HOME/.robota/personal"
   node <<'NODE'
   const fs = require('node:fs');
   const path = require('node:path');
   const state = fs.realpathSync(process.env.PERSONAL_AGENT_RECOVERY_STATE_DIR);
   const backup = fs.mkdtempSync(path.join(state, 'case-action-recovery-'));
   for (const name of fs.readdirSync(state)) {
     const settings = ['case-action-scope', 'case-connector-bindings', '.case-action-scope-recovery',
       '.case-action-scope-transitions', '.agent-presence'].includes(name);
     const lock = name.startsWith('.case-action-scope-') && /\.lock(?:\.|$)/.test(name);
     const oldLock = name.startsWith('.case-action-scope-connector-settings.sqlite');
     const caseLock = name.startsWith('.cases-connector-settings.lock') ||
       name.startsWith('.cases-connector-settings.sqlite');
     const workLock = name.startsWith('.feed-write.lock') || name.startsWith('.goal-write.lock');
     if (settings || lock || oldLock || caseLock || workLock)
       fs.renameSync(path.join(state, name), path.join(backup, name));
   }
   for (const name of ['.case-action-scope-connector-settings.sqlite',
     '.cases-connector-settings.sqlite']) {
     const guard = path.join(state, name);
     fs.mkdirSync(guard, { mode: 0o700 });
     fs.writeFileSync(path.join(guard, 'format'), 'case-action-directory-lock-v1\n', { mode: 0o600 });
   }
   console.log(`Moved case-request state to ${backup}`);
   NODE
   ```

   On Windows, run the equivalent command in PowerShell, replacing the state folder if needed:

   ```powershell
   $env:PERSONAL_AGENT_RECOVERY_STATE_DIR = Join-Path $HOME '.robota\personal'
   @'
   const fs = require('node:fs');
   const path = require('node:path');
   const state = fs.realpathSync(process.env.PERSONAL_AGENT_RECOVERY_STATE_DIR);
   const backup = fs.mkdtempSync(path.join(state, 'case-action-recovery-'));
   for (const name of fs.readdirSync(state)) {
     const settings = ['case-action-scope', 'case-connector-bindings', '.case-action-scope-recovery',
       '.case-action-scope-transitions', '.agent-presence'].includes(name);
     const lock = name.startsWith('.case-action-scope-') && /\.lock(?:\.|$)/.test(name);
     const oldLock = name.startsWith('.case-action-scope-connector-settings.sqlite');
     const caseLock = name.startsWith('.cases-connector-settings.lock') ||
       name.startsWith('.cases-connector-settings.sqlite');
     const workLock = name.startsWith('.feed-write.lock') || name.startsWith('.goal-write.lock');
     if (settings || lock || oldLock || caseLock || workLock)
       fs.renameSync(path.join(state, name), path.join(backup, name));
   }
   for (const name of ['.case-action-scope-connector-settings.sqlite',
     '.cases-connector-settings.sqlite']) {
     const guard = path.join(state, name);
     fs.mkdirSync(guard, { mode: 0o700 });
     fs.writeFileSync(path.join(guard, 'format'), 'case-action-directory-lock-v1\n', { mode: 0o600 });
   }
   console.log(`Moved case-request state to ${backup}`);
   '@ | node
   ```

3. Start only one upgraded agent first. Let its interrupted work recover and check the Feed and Goals
   before starting any other agents. Disconnect the affected connector normally before reconnecting it, and
   choose its case-request tools again only when needed. The moved files are a recovery record, not
   current settings; restoring them would also restore old choices.

## Messengers

Any messenger can reach your agent through an adapter of the standard channel contract
(`createChannelHub` and `IChannelAdapter`, in the personal agent app's `src/channels/` folder, where each
adapter is added). Only the sender ids
you verified for yourself on a channel get answers. Approvals arrive as buttons where the messenger has
them; elsewhere you get a note to approve in your Feed, because a typed "yes" is never an approval.
Goal reports are sent to your channels too. Approvals and reports go to the conversation you choose for
notices, so make it a direct chat with your agent, not a group. No messenger adapter ships yet; each is added as its own
adapter.

## Where it keeps things

Everything lives in one owner-only folder: `--state-dir <dir>`, else `PERSONAL_AGENT_STATE_DIR`, else
`~/.robota/personal`. It holds the profile (`config.json`), chats (`sessions/`), goal-run transcripts
(`goal-sessions/`), the library as plain Markdown (`wiki/`), goals and the feed (`goals/`), ideas
(`ideas/`), connectors (`connectors/`), their sign-ins and tokens (`connector-credentials/` and
`connector-tokens/`, readable only by you),
the browser profile, and the agent's `workspace/`. Back the folder up to keep everything.

## Use it from anywhere: your own server

When the browser loses its connection, it tries to reconnect to the current chat. If it cannot
reconnect, use **Retry**. If your browser session has expired, reopen the assistant from
the service where you signed in. Drafts in the open tab stay there while it tries to reconnect.

The agent can run on a small server (2 GB of memory leaves room for the first build) and be opened over HTTPS
from any browser. It still listens only on the server's loopback; Caddy, in the same bundle, holds the
certificate and forwards your domain to it. Point your domain's DNS at the server, open ports 80 and
443, then on the server:

```sh
curl -fsSLO https://raw.githubusercontent.com/woojubb/robota/main/docker/personal-agent/server/install.sh
sudo sh install.sh
```

It installs Docker, asks for the domain, an email for the certificate, the model and its key (typed
hidden, kept in an owner-only `secrets.env`), starts everything and prints the access code. The code
stays the same across restarts and updates; print it again with
`docker compose exec personal-agent personal-agent access-code` in `/opt/robota/docker/personal-agent/server`.
Run `install.sh` again to update; your settings, key and data are kept.
It needs Ubuntu 22.04 or later or Debian 13 or later: an older release has no Docker Compose v2
package, and the installer stops and says so.

Your data is in the `server_personal-agent-state` volume, and your settings and key are in `.env` and
`secrets.env` beside `compose.yaml`. To back the data up, run this as root in
`/opt/robota/docker/personal-agent/server`:

```sh
docker compose stop personal-agent
docker run --rm -v server_personal-agent-state:/state:ro -v /var/backups:/backup alpine \
  sh -c 'umask 077 && tar czf /backup/personal-agent-state.tgz -C /state .'
docker compose start personal-agent
```

The archive holds your connector sign-ins, so only root can read it. Keep a copy of it, `.env` and
`secrets.env` somewhere other than the server. To restore on a new server, run `install.sh` there
first, copy the archive into its `/var/backups`, and put your kept `.env` and `secrets.env` back beside
`compose.yaml`. A copy can lose the files' owner-only mode, so restore it with
`chmod 600 .env secrets.env /var/backups/personal-agent-state.tgz`. Then, on either server:

```sh
docker compose down
docker volume rm server_personal-agent-state
docker compose create
docker run --rm -v server_personal-agent-state:/state -v /var/backups:/backup:ro alpine \
  tar xzf /backup/personal-agent-state.tgz -C /state
docker compose up -d
```

The access code comes back with the data.

Without Docker, the same is `personal-agent start --server --public-url https://your.domain` behind any
TLS proxy that sends `/ws/` to port 7361 and everything else to port 7360 on loopback, keeping the
`Host` header.

## Run it in a container

The image builds from this repository and includes Chromium for the agent's browser:

```sh
OPENAI_API_KEY=... docker compose -f docker/personal-agent/compose.yaml up --build
docker compose -f docker/personal-agent/compose.yaml logs   # the URL, access code and HTTP bearer
```

The container takes its model from the `PERSONAL_AGENT_PROVIDER`, `PERSONAL_AGENT_MODEL`,
`PERSONAL_AGENT_BASE_URL` and `PERSONAL_AGENT_API_KEY_ENV` variables at every start, which replaces a
model chosen in Settings before it takes effect: change the variables instead.
`PERSONAL_AGENT_CONTEXT_WINDOW` states the model's context window in tokens for a model no provider
table lists, such as one reached through a gateway; without a known window, usage shows no maximum
and the conversation is never compacted automatically. Local mode
serves only loopback, so this Compose bundle shares the host's network (Linux). The state lives in
the `personal-agent-state` volume. `docker/personal-agent/smoke.sh` checks a built image against a
fixture model.

For one agent per user, see the [Docker image deployment guide](https://github.com/woojubb/robota/blob/main/docker/personal-agent/README.md)
or let the [Personal Agent host](https://github.com/woojubb/robota/blob/main/docker/personal-agent-host/README.md)
manage each user's unit, state, networking and HTTPS address.
