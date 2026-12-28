**Language:** [English](README.md) | [Korean](docs/README-KO.md)

# @robota-sdk/agent-cli

`robota` is the configurable terminal interface for Robota, assembled from the
same TypeScript libraries you can embed. It is a coding-capable agent within the environment whose
direction is [our agents developing and advancing our agents](../../VISION.md). Autonomous
self-evolution remains an ambition; the behavior below describes the current CLI. It reads your
project, edits files and runs commands under a permission system you control, and works with
Anthropic, OpenAI, Gemini, DeepSeek, Qwen, OpenRouter, Groq, Vercel AI Gateway and local OpenAI-compatible models.

The CLI is assembled from the same packages you can use in your own app: `@robota-sdk/agent-framework`
for the session, `@robota-sdk/agent-ui-terminal` for the terminal UI, and `@robota-sdk/agent-provider`
for the model providers. To build your own agent rather than use this one, start with the
[SDK guide](../../content/guide/sdk.md).

> **Beta.** Behavior may change before the stable release. Please
> [report issues](https://github.com/woojubb/robota/issues).

## Install

The npm CLI requires Node.js 22.12.0 or later.

```bash
npm install -g @robota-sdk/agent-cli   # installs the `robota` command
npx @robota-sdk/agent-cli              # or run it once without installing
```

Without Node.js, the installer scripts download the standalone binary for your platform (macOS and
Linux on arm64 or x64, Windows on x64) from the latest GitHub release, verify its SHA-256 and install
it to `<configured-user-state-dir>/bin`:

```bash
curl -fsSL https://raw.githubusercontent.com/woojubb/robota/main/scripts/install.sh | bash   # macOS and Linux
irm https://raw.githubusercontent.com/woojubb/robota/main/scripts/install.ps1 | iex          # Windows PowerShell
```

On macOS, Korean and other CJK input methods can crash inside Terminal.app; use a terminal such as
[iTerm2](https://iterm2.com/) instead.

## Build a separate product from npm packages

An application can depend on the published `@robota-sdk/agent-cli` and
`@robota-sdk/product-config` packages, and own its entry, identity, assets and packaging. The
`/host` entry binds one executable to a build-fixed, non-secret identity. It is separate from the
installed `robota` binary; direct `startCli`/`startCliEntry` calls to that binary still enforce its
embedded identity. Supply a literal identity produced by `embeddedProductIdentity` from an explicit
build config. The host validates and snapshots it before any session starts.

```ts
import { createProductCliHost } from '@robota-sdk/agent-cli/host';
import { productIdentity } from './product-identity.js';
import { productVersion } from './product-version.js';

const host = createProductCliHost({
  identity: productIdentity,
  version: productVersion,
  update: false,
  // webRoot: absolute path to this product's built browser assets, when --serve --open is used
});
await host.run();
```

The same entry must run for ordinary invocations, daemon starts and self-forked workers. The host
derives separate state, cache and log roots from its identity unless `runtimeDefaults` supplies
validated home-relative paths. Operational settings remain selected at invocation time. Update
checks are disabled unless the artifact explicitly supplies its own npm package and registry.
Omitted `sourceVersion` uses the consumer artifact version; omitted build metadata is null.

`@robota-sdk/agent-cli/desktop-host` provides trust admission, a curated CLI child environment,
daemon start/reconnect, strict loopback endpoint parsing and a matching CSP. The consumer's Electron
main process owns the window, native trust prompt, child-process execution and CSP installation;
its preload owns IPC, and its renderer uses `@robota-sdk/agent-ui-web/client`. The desktop helper
returns an endpoint only after the CLI has answered the trust and daemon commands. The consumer
packages its own renderer files and the same product-bound CLI entry as the sidecar.

`@robota-sdk/agent-cli/native-build` exports `buildProductNativeBinary` for host-matching Bun
builds (this repository builds with Bun 1.4.2) from an absolute consumer entry. It qualifies Koffi's installed native addon before
compiling and requires an absolute consumer-maintained third-party notices file, which it copies
beside the binary. Native addon builds require a matching macOS, Linux or Windows host; a compiled
binary re-enters its embedded entry for workers and the daemon. The caller owns signing and desktop
packaging. The browser asset root, when provided, must be an absolute directory packaged by the
consumer; a consumer host without one does not serve the SDK's built-in monitor assets.
Install `e2b@2.64.0` alongside the CLI before calling the native builder. Native compilation embeds
the complete hosted capability, including E2B; the resulting binary needs no adjacent SDK package.

## First run

Run `robota` inside a Git repository. It first asks whether to trust the folder: only a trusted
workspace can load the project's own settings, hooks, skills, plugins and MCP servers. Answer no and
the session starts **Restricted**, with your user settings and the built-in tools only. The first
time, it also asks whether to add a web search server (see [Search the web](#search-the-web)), then
walks you through choosing a provider and filling in its fields (model, base URL, API key), and
saves the profile to `<configured-user-state-dir>/settings.json`.

```bash
cd my-project
robota
```

### Choose how to use Claude

To use your own subscription, install [Claude Code with the native installer](https://code.claude.com/docs/en/setup)
and run these commands in a local terminal.

```bash
robota native auth status
robota native
```

The full CLI starts the installed program from your account's `.local/bin` directory. It owns
the terminal, authentication, tools and conversation in the current directory. Arguments after
`native` go directly to it, including `auth login`, `--continue`, `--help` and `-p`.
If you already exported `CLAUDE_CODE_OAUTH_TOKEN` from `claude setup-token`, the program
uses its [normal authentication rules](https://code.claude.com/docs/en/authentication).
Keep the value out of command arguments, Robota settings and project files.
Exit to return to your shell. No Robota profile, session or billing route changes.

Robota's Anthropic and native runtime providers use a [Console API key](https://platform.claude.com/settings/keys)
billed to your API account. To switch a saved profile to API billing, set
`ANTHROPIC_API_KEY` securely, configure the profile again and start a new conversation.
Robota leaves your selected profile unchanged when it detects a subscription credential.

To set up without prompts (for example on a server), create the profile and trust the workspace
with flags. The profile stores a reference to the environment variable, not the key itself, and the
variable must be set when you run the command:

```bash
robota --configure-provider anthropic --type anthropic --model claude-sonnet-4-6 \
  --api-key-env ANTHROPIC_API_KEY --set-current
robota trust --yes
```

`robota init` writes a starter `AGENTS.md` and `<configured-project-state-dir>/settings.json` for the current project; it needs Linux, and on another platform it says so and writes nothing.
`robota --configure` reruns the interactive provider setup, and `robota --reset` deletes
`<configured-user-state-dir>/settings.json`.

## What you can do

### Work in the terminal UI

`robota` starts an interactive session. Type a request, or `/` to open the command menu (`/help`
lists every command). `Esc` stops the current response, `Ctrl+R` searches the prompts you have typed
before (a secure attached terminal has no history search), and every key can be rebound in
`<configured-user-state-dir>/keybindings.json` (see the
[keybindings guide](../../content/guide/keybindings.md)).

The agent works with file and shell tools (`Read`, `Write`, `Edit`, `Glob`, `Grep`, `Bash`),
`WebFetch` and `AskUserQuestion`, and can hand work to subagents and background tasks. Your
project's `AGENTS.md` and `CLAUDE.md` are loaded as context in a trusted workspace, and `@path` in a
prompt attaches a project file.

```bash
robota                              # new session
robota --permission-mode acceptEdits
robota --screen-reader              # plain-text mode for screen readers
```

### Run one prompt from a script

Print mode (`-p`) runs a single prompt without the terminal UI and exits. With no prompt argument it
reads the prompt from piped stdin.

```bash
robota -p "List the TypeScript files in src/"
robota -p "Summarize this repository" --output-format json   # one JSON object: result, session_id
cat task.md | robota -p                                      # prompt from stdin
robota -p "Review this diff" --bare                          # without AGENTS.md, CLAUDE.md or plugins
robota --goal "make the failing tests pass"                  # work toward a goal over several turns
robota --goal "fix the parser" --goal-check "npm test"         # end it only when this passes
```

`--output-format` is `text` (default), `json` or `stream-json`. `--json-schema` asks for JSON matching
a schema, and `--system-prompt` / `--append-system-prompt` change the system prompt for the run. The
exit code is `0` on success and `1` on an error; `-p` exits `3` when no usable provider is
configured, and a `--goal` run that ends without reaching its goal exits `2`. `--goal-pr <base>` also
publishes the checked commit as a pull request, and `--resume <id> --goal-continue` goes on with an
unfinished goal. In a Git repository
you have not trusted, print mode, `--goal`, `--serve`, `robota mcp serve`, `robota daemon start` and
`robota session start` refuse to start; with `--safe-mode` or `--restricted-workspace` the first four
run Restricted instead, and `robota daemon start --restricted-workspace` and
`robota session start --restricted-workspace` start Restricted.

### Keep sessions, run them in the background, share a daemon

Sessions are saved, so you can come back to them.

```bash
robota -c                           # continue the most recent session
robota -r <id-or-name>              # resume a session
robota -r <id> --fork-session       # continue a copy, leaving the original as it was
robota -n "refactor auth"           # name a new session
```

Inside a session, `/resume` switches sessions, `/rename` names this one, `/fork` copies the
conversation into a background session, and `/cd <directory>` moves the conversation to another
directory.

A supervised session keeps running after you close the terminal, and a workspace daemon is one
long-lived runtime that terminals and the desktop app share. In a folder not trusted yet, the desktop
app asks in its window whether to trust it, start Restricted, or quit before it starts the daemon:

```bash
robota session start --background --name nightly
robota session list
robota session attach <supervised-id>          # add --observe to watch read-only
robota daemon start                            # then: robota --attach
robota daemon stop
```

See [Sessions and the daemon](../../content/guide/sessions-and-daemon.md).

### Control what the agent may do

Every tool call passes through deny rules, ask rules, allow rules and then the permission mode.

| Mode                | Reads | File edits | Shell commands                           |
| ------------------- | ----- | ---------- | ---------------------------------------- |
| `plan`              | yes   | refused    | refused (except built-in read-only ones) |
| `default`           | yes   | asks       | asks                                     |
| `acceptEdits`       | yes   | yes        | asks                                     |
| `auto`              | yes   | yes        | decided by a model classifier            |
| `bypassPermissions` | yes   | yes        | yes                                      |

Set the mode with `--permission-mode <mode>` (`--dry-run` is `plan`) or change it in a session with
`/permissions <mode>`. `/permissions` alone lists the rules in force and recent denials. Rules live in
any settings file:

```json
{
  "permissions": {
    "allow": ["Bash(pnpm *)", "Bash(git status)"],
    "ask": ["Bash(git push *)"],
    "deny": ["Bash(rm -rf *)", "Write(.env)"]
  }
}
```

An `ask` rule asks even in `bypassPermissions`, and a few actions are never approved automatically
in any mode: `rm` on the root, home or working directory, and writes into `.git`, `<configured-project-state-dir>`,
`.claude`, `.agents` or shell and tool configuration files.

Shell commands can also run inside an OS sandbox (bubblewrap on Linux, Seatbelt on macOS): `/sandbox`
switches between `auto-allow`, `regular` and `off`, and the `sandbox` settings key configures it.
A confined command cannot read the credential-bearing files under `<configured-user-state-dir>`
(`settings.json`, `credentials/`, `mcp-credentials/`, `remote-host-identity.json`, `secure/`,
`secure-v1/`).

Commands the agent runs (tools, hooks, background shells, a skill's `!` commands, MCP header
helpers) do not inherit the variables your provider profiles use as credentials — `$ENV:` references
and each provider's default key variable such as `OPENAI_API_KEY`; the runtime still authenticates
with them. To let commands see one, list it in your user settings:
`"commandEnvAllow": ["OPENAI_API_KEY"]` (project settings cannot do this). A variable you reference
explicitly in an MCP server definition still resolves. A `$ENV:` reference added during a session is
withheld from the next start.

When something misbehaves, `robota --safe-mode` starts with instruction files, skills, plugins, hooks
and MCP servers all off.

The trust manager holds approval for the exact folder while it runs. Reopening the CLI does not
require another approval, but restarting the manager or computer does. The
`<configured-user-state-dir>/workspace-trust.json` file records history and does not restore approval:

```bash
robota trust status    # is this workspace trusted, and what would trust load? (--json: one line)
robota trust --yes     # request trust for this folder; confirm at the terminal
robota trust revoke --yes
```

See [Permissions and hooks](../../content/guide/permissions-and-hooks.md).

### Choose providers and models

Each provider profile in `providers` names a `type` (`anthropic`, `openai`, `gemini`, `deepseek`,
`qwen`, `gemma`, `openrouter`, `groq`, `vercel-ai-gateway`), a model, and optionally a base URL and API key; `currentProvider`
picks the one to use. Setup fills the key in as a reference to an environment variable:

| Provider type       | Default key variable | Notes                                                                                                        |
| ------------------- | -------------------- | ------------------------------------------------------------------------------------------------------------ |
| `anthropic`         | `ANTHROPIC_API_KEY`  |                                                                                                              |
| `openai`            | `OPENAI_API_KEY`     | also other OpenAI-compatible endpoints, through `baseURL`; off OpenAI's endpoint its calls have unknown cost |
| `gemini`            | `GEMINI_API_KEY`     |                                                                                                              |
| `deepseek`          | `DEEPSEEK_API_KEY`   |                                                                                                              |
| `qwen`              | `DASHSCOPE_API_KEY`  | Alibaba Cloud Model Studio                                                                                   |
| `gemma`             | none                 | a local Gemma model; the base URL defaults to LM Studio's `http://localhost:1234/v1`                         |
| `openrouter`        | `OPENROUTER_API_KEY` | connect in the browser (`/provider add openrouter`) or with an API key; the call's billed cost is shown      |
| `groq`              | `GROQ_API_KEY`       | Groq's endpoint; cost is estimated from its dated list price                                                 |
| `vercel-ai-gateway` | `AI_GATEWAY_API_KEY` | Vercel AI Gateway; the call's billed cost is shown                                                           |

```json
{
  "currentProvider": "claude",
  "providers": {
    "claude": {
      "type": "anthropic",
      "model": "claude-sonnet-4-6",
      "apiKey": "$ENV:ANTHROPIC_API_KEY"
    }
  }
}
```

A model's context window comes from the provider's table or from the profile. When nothing states it
for the active model, the CLI says so once at startup, usage shows tokens without a maximum, and
nothing compacts automatically. State it under the profile:
`"options": { "models": { "<model>": { "contextWindow": 128000 } } }` (`maxOutput` and `price` go in
the same entry). `--effort <level>` is passed to the serving provider, which applies the level its
model supports and reports it; with no flag, setting or preset the provider's own default applies.

In a session, `/provider list`, `/provider switch <profile>`, `/provider add` and `/provider test`
manage profiles. For one run, `--provider <profile>` picks a profile (add `--set-current` to make it
the default), `--model` overrides the model, `--fallback-model a,b` continues a turn on another model
when the first is overloaded, `--effort <level>` sets model effort, and `--advisor <profile[:model]>`
lets the model consult a second model. See [Providers](../../content/guide/providers.md) and
[Local LLM setup](../../content/guide/local-llm.md).

### Search the web

Web search reaches the model in two ways, and you can use both.

- **The model's own search.** Anthropic and OpenAI on its own API search server-side by default,
  and the vendor bills the searches. Turn it off by setting
  `"options": { "nativeWebTools": { "webSearch": false } }` on the profile; a profile that sets
  `nativeWebTools` is used as written. It stays off where the vendor offers no such tool next to
  this CLI's own tools: an OpenAI profile with a custom `baseURL`, Chat Completions or
  `OPENAI_BASE_URL`, and an OpenAI model without web search such as `gpt-4.1-nano`. An Anthropic
  reply that cites the web ends with a `[Sources]` list.
  Gemini searches only when its profile sets `"webSearch": true`, on Gemini 3 or later: Google's
  [terms](https://ai.google.dev/gemini-api/terms) attach conditions to showing and storing grounded
  results, and a terminal cannot show the search suggestions they call for, so read them first.
- **An MCP server you choose.** Any model can search through one. The first interactive start asks
  once whether to add Exa (`https://mcp.exa.ai/mcp`) or Parallel (`https://mcp.parallel.ai/mcp`), or
  to skip. Neither needs an API key, and your search queries go to the service you pick. The choice
  is saved under `mcpServers` in `<configured-user-state-dir>/settings.json`, approved, and connected
  in that session. Later, `robota mcp add exa`, `robota mcp add parallel` or
  `robota mcp add <name> <https-url>` does the same without a prompt; the server connects on the next
  start, and `/mcp revoke <name>` withdraws it. You can also declare any search server yourself under
  `mcpServers`, as below.

### Connect MCP servers, or serve the session over MCP

Declare remote MCP servers under `mcpServers` in a settings file. A declared server is not connected
until you approve it: `/mcp` shows each server's state, and `/mcp approve <server>` connects it in
the running session and keeps the approval in `<configured-user-state-dir>/mcp-approvals.json` for later starts. A
server that uses OAuth also needs a sign-in — `/mcp login <server>` in a session, or
`robota mcp login <server>` in a terminal — and connects once you sign in.
`robota mcp add <name> <https-url>` adds an HTTP server to your user settings and approves it in
one step.

```json
{
  "mcpServers": {
    "docs": { "type": "http", "url": "https://mcp.example.com/mcp", "oauth": {} }
  }
}
```

An HTTP or stdio definition can explicitly select `"protocolVersion": "2026-07-28"` for a stateless
peer. Omit that field for the legacy handshake. Changing it requires approval again; unsupported values
are refused rather than silently ignored. The selected version is visible in the definition details.
Startup reports unavailable client-input, subscription and extension capabilities. Selecting this
version does not enable distributed Skills or give the server any additional authority. Add
`"skills": true` to explicitly opt that definition into a peer's advertised Skills extension;
changing this selection requires fresh server approval. `/mcp skill-list <server>` reads metadata
only. A local terminal or app user can review `/mcp skill-inspect <server> <uri>`, then copy its
`/mcp skill-approve <server> <uri> <fingerprint>` command to consent to those exact instructions and
frontmatter. `/mcp skill-withdraw <server> <uri>` withdraws that consent. JSON string arrays also
accept opaque names and URIs containing spaces. Content decisions persist separately in
`<configured-user-state-dir>/mcp-skill-approvals.json`, bound to the host origin, workspace and URI.
Observed changed or removed manifests withdraw consent even if the peer later reverts them.
Discovery returns an exact invocation name for each supported skill, or a reason its profile is
unavailable. Invoke that name through the session's skill command. Instructions load only when
the actual turn starts, under current content consent; ending or cancelling that turn closes its
activation. A queued or cancelled request does not load instructions into another turn. Remote
shell expressions remain instruction text and do not execute as local preprocessing. During an
active execution, `/skill-read ["<invocation-name>", "<resource-uri>"]` reads a listed supporting
file with fresh verification. A fork can read only files from its own activations; a nested SKILL.md remains
supporting data until separately approved and activated.

MCP calls recheck approval and the current source immediately before dispatch. Removing or
replacing a definition, revoking approval, changing required workspace trust, or closing the
composition refuses new calls through retained tools. Calls already dispatched keep their real
outcome; revocation is not rollback. A changed configuration needs a fresh startup and approval
rather than silently substituting a new connection into an existing tool chain. The startup host
also exposes declarative contribution descriptors bound to configuration fingerprints, without
credential values or an invented server version.

| Surface                                    | Verified coverage                                                                      | Limit                                                   |
| ------------------------------------------ | -------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| Linux interactive, serve and print startup | Real admitted stdio calls; changed settings refused before another call                | Shared startup composition; not a rendered app UI trial |
| Installed Linux bundle in serve startup    | Disable, uninstall and selected-revision update; durable approval rechecked at restart | Already dispatched calls settle; no rollback claim      |
| Remote HTTP                                | Composition, transport admission and call routing regressions                          | No live account benchmark                               |
| macOS and Windows                          | Repository CI build routes                                                             | No external-plugin pilot on those OSes                  |

`robota mcp serve` does the reverse: it serves one agent session to an MCP host over stdio (or over
authenticated HTTP with the `--http-*` and `--oauth-*` flags). Trust the project first, and give the
host the absolute path of `robota` and the project directory:

```json
{
  "mcpServers": {
    "robota": {
      "command": "/absolute/path/to/robota",
      "args": ["mcp", "serve"],
      "cwd": "/absolute/path/to/trusted/project"
    }
  }
}
```

See [MCP](../../content/guide/mcp.md).

### Add skills, commands, agents and plugins

Skills and commands are Markdown files the CLI finds in `<configured-project-state-dir>/skills/`, `.claude/skills/`,
`.claude/commands/` and `.agents/skills/` — in a trusted project and under your home directory. Each
one becomes a slash command (`/<name>`), and `/skills` lists them. Agent definitions are read from
`<configured-project-state-dir>/agents/`, `.agents/agents/` and `.claude/agents/`. Plugins bundle these together with hooks,
themes and MCP servers:

```text
/plugin marketplace add <source>
/plugin install <name>@<marketplace>
/plugin                              # open the plugin manager
```

See the [CLI guide](../../content/guide/cli.md) for skill frontmatter and plugin management.

### Use the graphical interface

The npm CLI includes an optional local browser view. In your project folder, run
`robota --serve --open` or use `npx @robota-sdk/agent-cli --serve --open`. Enter the
`Browser access code` printed in your terminal. The CLI serves the page on `127.0.0.1`
and stops the session when you stop the command. The standalone CLI binary omits the browser files.

You can also [download the desktop app](https://github.com/woojubb/robota/releases/latest).
It bundles its own runtime and works without a CLI installation. See
[The GUI and the Desktop App](../../content/guide/gui.md) for setup and
[the desktop project](../../apps/agent-app/docs/README.md) for build instructions.

### Let other apps and services use the agent

`robota --serve --http-port <port>` also serves the agent over HTTP on `127.0.0.1:<port>`, so another
application or service can use it without a Robota client library. With port `0` the system picks a free
port, and stderr names the bound address. Every request presents the
bearer you choose in `ROBOTA_HTTP_TOKEN` (at least 32 characters); the runtime removes it from its
environment, so the commands it runs do not inherit it. A command running as the same OS user can
still read the server's launch environment unless the OS sandbox confines it (or the server runs
as a separate user), so enable the sandbox on a server. With the bearer it binds loopback only.

To reach it from elsewhere, either put your own reverse proxy or tunnel in front, or serve it as an
OAuth resource server, the same way `robota mcp serve` does: give `--http-public-url`, `--oauth-issuer`,
`--oauth-scopes` and `--oauth-allowed-subjects` (optionally `--http-host <ip>` and `--trusted-proxy`)
and no `ROBOTA_HTTP_TOKEN`. Clients then present access tokens from that issuer whose audience is the
public URL, which carry the scopes and name an allowed subject. The routes below are served under the
public URL's path, and its RFC 9728 metadata at `/.well-known/oauth-protected-resource<path>`.

```bash
ROBOTA_HTTP_TOKEN="$(openssl rand -hex 32)" robota --serve --http-port 8787
robota --serve --http-port 8787 --http-host 0.0.0.0 \
  --http-public-url https://agents.example.com/agent --oauth-issuer https://auth.example.com \
  --oauth-scopes agent.run --oauth-allowed-subjects client-a
```

| Request                                                     | Does                                                                                                                                                                                     |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /submit` `{"prompt": "...", "receivePrompts"?: true}` | Runs a turn and streams it as SSE (`text_delta`, `complete`, `error`; with `receivePrompts`, also `permission_request`, `ask_request`, `prompt_resolved`); `409` while a turn is running |
| `GET /prompts` · `POST /prompts/<id>` `{"result": true}`    | Lists the open permission/ask prompts · answers one (`{"response": ...}` for an ask)                                                                                                     |
| `POST /command` `{"name": "help", "args": ""}`              | Runs a slash command                                                                                                                                                                     |
| `POST /abort` · `POST /cancel-queue`                        | Aborts the running turn · drops the queued prompt                                                                                                                                        |
| `GET /messages` · `/context` · `/executing` · `/pending`    | Reads the conversation and its state                                                                                                                                                     |

A client that submits with `receivePrompts: true` answers the permission and ask prompts its turn
raises; without it, a question no other client answers is denied, so choose the permission mode and
rules the server runs under.

`robota acp` serves the agent to an editor (Zed, JetBrains and other
[Agent Client Protocol](https://agentclientprotocol.com/) clients) over stdio. Configure the editor to
run `robota acp` with the project folder as its working directory. Workspace trust, permissions and
the sandbox apply as in the terminal, and the editor asks you to approve each tool call the terminal
would. See [Editors](../../content/guide/cli.md#editors-agent-client-protocol).

### Watch a session read-only

`robota --serve --observer-port <port>` also opens a second WebSocket listener on
`127.0.0.1:<port>` that only watches. It has its own token, which you choose in
`ROBOTA_OBSERVER_TOKEN` (at least 32 characters); nothing is minted, and the runtime prints only
`Observer listening on ws://127.0.0.1:<port> (read-only)` on stderr. A client presents the token as
`?token=` or as the WebSocket subprotocol, as on the driver listener. The token and the port must
differ from the driver listener's and from `ROBOTA_HTTP_TOKEN` and `--http-port`: a shared
credential would let the holder of the read-only token drive through the other listener. A busy
port fails the start instead of moving to the next one. With port `0` the system picks a free port,
which that line names.

```bash
ROBOTA_OBSERVER_TOKEN="$(openssl rand -hex 32)" robota --serve --observer-port 7171
```

An observer reads the session's conversation and state and the host's list of sessions. It cannot
submit, answer prompts, run commands, abort, switch or start sessions, or write settings, and it
never receives prompts; asking for the `drive` role is refused. It joins the session the runtime
started with and a driver's switch to another session does not move it. When it disconnects, the
session and the runtime go on, and its reconnect joins the same session. The runtime removes the
token from its environment, so the commands it runs do not inherit it, but a command running as the
same OS user can still read the server's launch environment unless the OS sandbox confines it, so
enable the sandbox on a server. A secure runtime and a hosted task worker refuse the flag, and it
is valid only with `--serve`.

### Reach other sessions and your other devices

`/peers` lists the other live `robota` sessions on this machine, and `/peers send <session-id>
<message>` sends one a message; the receiving session handles it under its own permissions, like
its own work. `/handoff <session-id>` moves this conversation to another session once both sides
confirm. To reach your other devices too, create a device identity with `/devices init`, link each
new device with `/devices add` and `/devices join`, and set `transports.mesh.enabled` to `true` in
your user settings. `/remote-control enable` pairs a browser to co-drive the current session.

See [Devices and remote control](../../content/guide/devices-and-remote.md).

### Create a keyring for secure conversations

```bash
robota secure setup              # create the keyring; the recovery key is shown once
robota secure status             # the keyring file, its slots and its key fingerprint (no passphrase)
robota secure verify             # unlock and check the stored key (--recovery: use the recovery key)
robota secure change-passphrase  # set a new passphrase (--recovery: reset a forgotten one)
robota secure enable             # migrate existing conversations, then turn secure mode on
robota secure disable            # turn secure mode off for new conversations
```

The passphrase and the recovery key are typed at the terminal when asked, never given as an argument
and never read from the environment or a pipe, so a program without a terminal of its own, such as the
agent's shell tool, cannot run these for you. Every program running as you can read the keyring file,
so the passphrase (at least 12 characters, not one short pattern repeated) is what protects it. The
keyring file is the only copy of your keys, and changing the passphrase does not lock out a copy
someone already took. Creating a keyring does not by itself change how sessions are saved.

Secure conversations are optional. After `secure setup`, run `secure enable` at an interactive
terminal with all Robota sessions closed. It verifies the keyring, migrates supported existing
conversation data, and refuses activation if plaintext conversation data remains. Resolve anything
it reports before trying again; it never silently discards a conversation or a forked worktree.
Secure CLI conversations are available on macOS and Linux. Windows keeps plaintext
CLI conversations; `secure enable` and secure session startup refuse there. Secure desktop
conversations are available on macOS.
On macOS the terminal and the background runtime refuse debugger attach while secure mode is on, so
another program of your account cannot read the open keys from memory. Set
`ROBOTA_ALLOW_DEBUGGER_ATTACH=1` to debug one of them; that process then refuses to open the keys and
says so.
While secure mode is on, new conversations use the dedicated `secure-v1` storage area. The desktop
app requires **File → Unlock Secure Conversation…** after opening; closing or reloading its window
locks the session and discards unsent drafts and attachment paths. `secure disable` requires terminal
confirmation and all current-version sessions to exit. New conversations then use plaintext storage;
the sealed archive and keyring stay in place. Do not run an older Robota version against this state
while secure mode is on: older versions cannot honor the secure mode choice.

### Check your setup and usage

```bash
robota doctor            # settings layers, provider, trust, storage, plugins, hooks, MCP
robota usage             # sessions, turns, tokens and cost for the last 7 days (--period 30d)
robota --check-update    # is a newer version on npm?
robota eval <definition> # run an evals-as-code definition; exits 1 on a metric breach
```

## Configuration files

Settings are merged from these files, lowest priority first. The two user files always apply; the
four project files apply only in a trusted workspace.

| File                                                 | Scope                                   |
| ---------------------------------------------------- | --------------------------------------- |
| `<configured-user-state-dir>/settings.json`          | user                                    |
| `~/.claude/settings.json`                            | user (Claude Code-compatible)           |
| `<configured-project-state-dir>/settings.json`       | project, committed                      |
| `<configured-project-state-dir>/settings.local.json` | project, local to this machine          |
| `.claude/settings.json`                              | project (Claude Code-compatible)        |
| `.claude/settings.local.json`                        | project, local (Claude Code-compatible) |

Other files the CLI keeps under `<configured-user-state-dir>/`:

| Path                   | Contents                                                                                       |
| ---------------------- | ---------------------------------------------------------------------------------------------- |
| `workspace-trust.json` | approval history; live grants stay with the trust manager                                      |
| `sessions/`            | saved sessions (a trusted project may keep them in `<configured-project-state-dir>/sessions/`) |
| `history.jsonl`        | prompts you typed, for `Ctrl+R` (`"promptHistory": false` turns it off)                        |
| `keybindings.json`     | key bindings                                                                                   |
| `themes/`              | your own `/theme` themes                                                                       |
| `plugins/`             | installed plugins (a project may have its own `<configured-project-state-dir>/plugins/`)       |
| `mcp-credentials/`     | OAuth tokens for MCP servers, readable by you only                                             |
| `secure/keyring.json`  | your keyring for secure conversations, protected by your passphrase and recovery key           |

## Use it from code

The package exports `startCliEntry`, the complete entry the executable runs, and its options
type `IStartCliOptions`. It installs configured diagnostics, the interactive crash policy and
startup error handling, then calls `startCli`. Use `startCli` directly when the host owns those
process policies. The package is ESM-only: load it with `import`, not `require()`.

A subagent runs in a child process that starts your entry script again with a worker flag; when
`startCliEntry()` or `startCli()` sees that flag it runs the subagent instead of the CLI, and the
returned promise never settles (the worker ends the process). Call the entry from the script Node
started, and put
nothing before it that must not run once per subagent.

The ordinary built-in entry keeps its own identity when another product's canonical variables are
present. Installed entries accept canonical operational values only with a matching `PRODUCT_ID`;
product-prefixed aliases and explicit host file selection remain available. The unembedded library's
explicit `environment`, `productConfig`, or `productConfigFile` options are host construction inputs.
Before execution, product variables in the process environment are replaced by the resolved
invocation so spawned tools and workers inherit that product. Embedding hosts that run multiple
invocations must keep and pass their own environment snapshots.

A headless Restricted start reports its ignored configured project settings files on stderr.
An untrusted refusal names the configured `<cli> trust --yes` command.

### Hosted task-worker execution

The library also exports `HostedOrganizationControl` and `createHostedOrganizationGateway` for
the owner-hosted company backend. This composition requires an anchored `OrganizationLedger`,
an `OrganizationAudit`, provider-backed worker inventory and named detection, containment,
assessment and recovery owners. The gateway serves the configured admission endpoints and
OpenAI model endpoints; its worker ingress has no policy, approval or recovery routes.
Each model-only grant has a distinct owner-issued task token and runtime binding. The logical task
root survives grant rotation; provider inventory and gateway admission pin its current binding. Issuer signing
capabilities, upstream credentials, policy, audit and private payload storage stay outside workers.
Sign task access with the exported `hostedWorkerAccessBytes` and provision E2B workers with an
`organization` binding; `createE2BOrganizationInventory` enumerates all pages, including paused
workers, and rechecks ownership before deletion. Owner stop methods persist withdrawal first,
abort affected broker calls, and wait for descendant provider cleanup; unresolved cleanup is
reported to the incident owners.

`HostedOrganizationPayloads` stores bounded request/response bytes in an owner-only directory;
the durable journal and audit retain digests rather than these bodies. Install
`createHostedOrganizationModelAction` with a fixed provider endpoint/model, owner-selected
reservation, input/output bounds and explicit upstream idempotency support. A mandatory trusted
`countInputTokens` port counts the exact immutable upstream input before dispatch; input plus the
owner-selected output cap must fit the token and conservative cost reservation.
`createHostedOrganizationInputTokenCounter` connects a fixed private counting endpoint through an
owner-selected encoder. A Responses counter does not establish exact Chat token counts; select a
verified counter for that surface. The counting service must be read-only and covered by the
owner's pricing assumptions. The gateway buffers
the upstream result until durable settlement, then returns JSON or OpenAI stream events.
Configure the worker's OpenAI profile with `options: { durableOperations: true }`: one operation
identity survives SDK retries, and missing identities are refused. Unknown provider outcomes
retain reservations and require asset-owner reconciliation; this adapter never retries upstream.
The private payload store retains digest-bound operation claims for recovery. Owner code may
load those claims with `operation` and call `reconcileExternalOperation` with confirmed asset-owner
evidence. Reconciliation charges the entire retained reservation and cannot restore revoked
authority; the worker gateway exposes no reconciliation route.
Broker supervisory token/cost observations report settled usage; pending reservations remain
enforced by the hierarchical ledger. Local process and wire tests establish these software paths,
while physical containment, provider billing and independent remote custody require deployment
measurements.

Hosted posture requires current signed admission for a separate task worker and company broker.
It needs a Linux or macOS host: the runtime proves its deployment files and stores from their POSIX
owner and mode, so on Windows a hosted posture is refused before the deployment file is opened.
The stock E2B executor is an explicitly installed capability for the npm/Node CLI. Local npm
installation does not install or load the E2B SDK. Hosted execution on Node.js requires version
22.19.0 or later. Enable stock hosting in the same project:

```sh
npm install @robota-sdk/agent-cli e2b@2.64.0
```

For a global CLI installation, install both into the same global prefix:

```sh
npm install --global @robota-sdk/agent-cli e2b@2.64.0
```

Existing E2B helpers remain exported from the CLI package; their asynchronous provider operations
require that explicit SDK installation. A missing SDK refuses stock hosted startup before admission
requests, with installation guidance, and never runs the task on the host. A host supplying its own
`hostedRuntimeExecutorFactory` does not need E2B. Stock standalone full/headless binaries and the
desktop's bundled runtime embed E2B support.

The executor runs the stock CLI inside the admitted worker. The runtime forwards arguments,
input and output and owns cancellation, credential expiry and provider deletion; it does not run
task tools against its own filesystem. Direct `--api-key` configuration is refused.

`PRODUCT_HOSTED_RUNTIME_CONFIG` selects an owner-controlled version-3 deployment file. It retains
`identity`, `epoch`, `worker`, `broker`, `snapshot`, `lifetimeMs` and `probeTimeoutMs`, and requires
`limits: { sessions, modelCalls, modelTokens, costMicros }` with nonnegative safe integer ceilings.
Version-2 deployments and proofs are refused because they cannot attest current accounting.
The worker and broker answer version-3 admission challenges with the configured limits; worker
proofs carry `usage: null`, while broker proofs carry cumulative usage in that same four-counter
shape. The broker measures registered sessions and provider calls outside the worker for the
current identity and epoch. Counts and micro-cost units come from its trusted instrumentation,
not CLI output, model messages or a checkpoint. Both attestations sign the fixed tuple returned by
the exported `hostedAdmissionBytes`, binding limits and accounting to the current challenge,
identity, root, epoch and checkpoint. The issuer must validate requested limits against owner policy
before attesting them.

`HostedRuntimeController.status()` exposes the latest verified observations to the owner. The
controller checks them before executor allocation, during admission refresh and after short
executions before reporting success. Invalid, regressing, unavailable or over-limit observations
refuse admission or stop and release owned execution. Runtime ceilings supervise observed totals;
the broker's per-request reservations must bound new model calls and their maximum token/cost
usage before dispatch. Supervisory polling does not replace those reservations or establish an
invoice hard cap. The broker must retain cumulative accounting across controller restart/resume;
recovered task content cannot reset it. Actual provider charges and cleanup remain separately
measured operational evidence.

The operator supplies `PRODUCT_E2B_API_KEY` to the runtime and sets
`PRODUCT_HOSTED_WORKER_EXECUTION_CONFIG` to an absolute owner-only JSON file. Its version-1 shape is:

```json
{
  "version": 1,
  "templateId": "operator-pinned-template",
  "nodeExecutable": "/usr/local/bin/node",
  "workspaceRoot": "/workspace",
  "entrypoint": { "path": "/opt/agent/cli.mjs", "digest": "<sha256>" },
  "productConfig": { "path": "/opt/agent/product.env", "digest": "<sha256>" },
  "access": {
    "version": 1,
    "identity": {
      "tenant": "...",
      "task": "...",
      "rootTask": "...",
      "actor": "...",
      "runtime": "..."
    },
    "worker": "...",
    "broker": "...",
    "epoch": 1,
    "endpoint": "https://company-broker.example/v1",
    "token": "<task-scoped-broker-token>",
    "issuedAt": 0,
    "expiresAt": 0,
    "signature": "<broker-ed25519-base64url-signature>"
  }
}
```

The broker signs the fixed tuple encoded by `hostedWorkerAccessBytes` in the implementation.
Access must match the admission's identity, resources and epoch, use the admitted broker origin,
and expire within both admission and sixty seconds of issuance. This executor ends execution at
expiry; it does not renew credentials. The template's CLI and product environment artifacts must
match their pinned digests. The product artifact accepts only CLI product metadata variables.
Provider metadata must match task ownership and the template, with public traffic disabled and
outbound access limited to the broker hostname and no attached volumes. The resource must already
be running, with timeout deletion and auto-resume disabled; connecting a paused memory image is
refused. These checks do not establish measured cloud containment.

An owner backend can call `provisionE2BTaskWorker` before issuing admission. It creates the
operator-selected clean template with closed networking, no worker credentials or volumes, and
an exclusive new workspace. It returns the resource, workspace root, operation ID, checkpoint
reference, optional conversation artifact receipt and an idempotent `release()` operation. The management capability stays in this
owner-side SDK composition. After the receipt, the owner signs current worker/broker admission
and task access for the returned resource and configures that workspace in the execution input.

For recovery, supply an owner-approved `{ id, digest }` reference and the matching UTF-8 JSON bytes
in `checkpoint`. The manifest has `version: 1`, `id`, the source `identity`, `epoch`, `worker`, and
`files: [{ path, base64 }]`. Paths are relative regular workspace files; private HOME/TMPDIR and link or memory records
are not accepted. Owner authority journals stay outside this workspace. The source must belong
to the same tenant/task/root and precede the current epoch and runtime. File bytes are read back
and compared before the owner receives a successful result. Treat recovered project content as
untrusted; current profile, policy and credentials come from the clean operator composition.
For conversation recovery, use manifest `version: 2` with the same fields and `session` containing
an existing versioned session-record envelope (`{ schemaVersion, record }`). Only the conversation,
name, selector and timestamps survive. Saved system messages/prompts, message metadata, tool schemas,
VM state, goals, background jobs, loops, memory references and branch pointers do not restore;
current composition rebuilds execution and authority. Display history is rebuilt from the projected
conversation; saved events are not imported. The record's cwd becomes the fresh workspace.
Pass the returned `resumeSession: { id, path, digest }` in the private worker execution input and
invoke `--resume <id>` (or `--continue`, optionally with `--fork-session`). The default executor
verifies the receipt and copies the projected record into the current product artifact's selected
private user session store before CLI startup. It refuses an existing destination, mismatched
selector/digest, malformed record or a user state root inside recovered project files. No saved
settings, trust decision or credential is imported. A resume without this receipt refuses execution.

The default executor accepts this filesystem checkpoint only when signed current admission and
provider metadata agree on its digest, fresh identity/epoch and source resource. It does not
restore provider memory snapshots or reconnect the checkpoint source. Setup failures delete
verified allocations; unknown creation/ownership and unresolved deletion return
`E2BWorkerProvisioningError` with reconciliation identifiers. The external owner must retain and
reconcile those outcomes rather than retry or report cleanup as successful.

The worker receives a closed environment with private HOME/TMPDIR, product configuration and the
scoped broker token through the OpenAI-compatible provider interface. Management and upstream
credentials stay outside the worker. Interactive input uses a PTY; input EOF requests the stock
CLI's Ctrl-C shutdown. For `--serve`, include `serve: { port, workerPort, token }` in the private
execution input. `port` selects the runtime's IPv4 loopback ingress (`0` assigns a free port);
`workerPort` selects the worker daemon port (`0` lets the worker's system choose). Generate a fresh,
unpredictable owner client `token` of 32–256 URL-safe characters and connect to the printed runtime
URL with `?token=<token>`. The runtime prints it once the worker's CLI has written
`WebSocket listening on ws://127.0.0.1:<port>`, so the pinned worker artifact must be a CLI that does.
The runtime validates the client token, Host and Origin, then carries binary WebSocket traffic
through an owned provider command to the pinned worker loopback listener. It replaces client
headers and credentials with a separate per-launch worker token. The owner token and provider
management capability stay in the runtime. Stopping execution closes the listener and clients
and deletes the worker. This local ingress does not provide remote desktop pairing or TLS.
Credential renewal requires broker integration; this executor still ends at its signed access expiry.

Embedders can override the installed executor with `hostedRuntimeExecutorFactory`. It receives
`(admission, signal, invocation)` with immutable captured arguments and returns `run`, `stop` and
`release`. The adapter owns authenticated communication, input/output and trusted usage reporting;
stop and release settle only after cleanup. Missing or invalid authority refuses execution without
entering local host adapters. CLI flags request behavior and never confer company authority.
`hostedRuntimeClock` replaces the clock that admissions, credentials and lifetimes are measured by.

## Remote desktop owner composition

Use `HostedDesktopWorkerPort.connect({ endpoint, token, worker, control })` with the owner's private
runtime loopback ingress. It discovers and pins the actual worker session; retain this carrier across
desktop reconnects. Create `HostedDesktopAuthorization` with the public HTTPS URL, pinned issuer,
current `HostedOrganizationControl`, and owner-selected bindings containing `id`, `user`, `client`,
the discovered `session`, and the same `worker`. Give `HostedDesktopGateway` the owner's HTTPS server,
that authorization, a `HostedDesktopAuthorityStore` and a binding-ID-to-worker-port map. The store uses
a private existing directory and an independently held organization ledger anchor; `create: true` is only
for first creation. Store loss, rollback or an uncertain anchor acknowledgment refuses access.

The issuer signs a short-lived asymmetric JWT with exact `sub`, `client_id`, `tenant`, `task`, `session`,
`workload` and `epoch` binding claims, unique `jti`, `iat`, and `exp`. Ordinary credentials have the public
URL as audience and `desktop:pair desktop:drive` scopes. A separate operator credential has
`<publicUrl>/approval` as audience and `desktop:approve` scope. Credentials expire within two minutes;
pairing grants at most one minute and never extends current company authority. Reconnect uses new JWTs,
withdraws the previous connection and preserves the pinned worker session. Issuer/JWK outages and current
grant withdrawal close active access. `gateway.revoke(bindingId)` is an owner-only withdrawal API.

Remote traffic requires TLS and the pinned Host/Origin. TLS termination requires explicitly selected
proxy IPs with matching HTTPS forwarding headers; arbitrary proxy headers are refused. The renderer
cannot switch tasks/sessions, execute slash commands, change settings, or approve permissions. The
main-process operator channel binds Allow once/Deny to the currently pending operation digest and
rejects replay. Run all authority stores and gateway/control composition outside the task worker.
These local integration checks do not establish deployed cloud containment or operational latency.

## Work on the CLI in this repository

```bash
pnpm install && pnpm build
pnpm cli:dev          # run the CLI from source
pnpm cli:trust        # trust this repository for the source CLI
```

## Documentation

- [CLI guide](../../content/guide/cli.md) — every command, flag and setting
- [Sessions and the daemon](../../content/guide/sessions-and-daemon.md)
- [Permissions and hooks](../../content/guide/permissions-and-hooks.md)
- [Providers](../../content/guide/providers.md) and [Local LLM setup](../../content/guide/local-llm.md)
- [MCP](../../content/guide/mcp.md)
- [Devices and remote control](../../content/guide/devices-and-remote.md)
- [SPEC.md](./docs/SPEC.md) — what this package owns and guarantees

## License

This package is dual-licensed under the [GNU AGPL-3.0](../../LICENSE) or a
[commercial license](../../COMMERCIAL.md). See [LICENSING.md](../../LICENSING.md).
