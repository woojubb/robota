---
title: The GUI and the Desktop App
description: Install the desktop app or open the npm CLI’s optional local browser view. Learn how to start a session, answer prompts and change settings.
---

# The GUI and the Desktop App

The desktop app and the CLI’s optional local browser view share a graphical interface (GUI).
Both show the conversation, requests for permission, settings and background tasks.
The agent runs on your computer in both cases.

## Two ways in

| Client | What you need | How long the session runs |
| --- | --- | --- |
| [Desktop app](#the-desktop-app) | The app includes the runtime and needs no separate CLI installation. | The folder’s workspace daemon keeps running after you close the window. |
| [CLI local browser view](#in-a-browser) | The [npm CLI](../getting-started/README.md) and an interactive terminal. | The session ends when you stop `__PRODUCT_CLI_NAME__ --serve --open`. |

To follow a session on another device, set up
[remote control](./devices-and-remote.md#prerequisites) and pair a browser with an interactive CLI session.
The paired page shows that conversation and lets you answer questions and permission requests.
Enter new prompts in the terminal.

### In a browser

The npm CLI includes the browser files. The standalone CLI binary omits them.
In your project folder, run `__PRODUCT_CLI_NAME__ --serve --open` with the npm CLI installed.
To try it without a global install, run this command in the same folder.

```bash
npx @robota-sdk/agent-cli --serve --open
```

The CLI opens your default browser and prints two lines in the terminal.

```text
Local browser view for __PRODUCT_DISPLAY_NAME__ CLI is open at http://127.0.0.1:<port>
Browser access code: …
```

Enter the code in the browser and choose **Open local session**. Look for **CLI · Local** beside
the product name. The CLI supplies a token for the page’s loopback WebSocket so other pages
in the browser cannot use that connection.
Press Ctrl+C in the terminal to stop the session. The desktop app and
`__PRODUCT_CLI_NAME__ --attach` use the workspace daemon and cannot join this session.

In a folder you have not decided about, `__PRODUCT_CLI_NAME__ --serve --open` asks in the terminal before it
starts: `y` trusts the folder, `r` starts Restricted, and anything else quits. Plain `--serve` refuses
instead, and so does `--serve --open` when its terminal cannot answer; both name the ways past:
`__PRODUCT_CLI_NAME__ trust --yes`, or `--restricted-workspace`. See [the first run](#the-first-run).

### The desktop app

[Download the desktop app](__PROJECT_REPOSITORY_URL__/releases/latest) for your operating system.
Look for `__PRODUCT_ARTIFACT_PREFIX__-desktop-<version>-<arch>` with the extension `.dmg` or `.zip`
for macOS, `.exe` for Windows, or `.AppImage` or `.deb` for Linux.

The macOS disk image is signed and notarized. The Windows and Linux installers are **not
code-signed**, so the operating system can warn on the first launch:

- **Windows** SmartScreen warns. Choose **More info**, then **Run anyway**.
- **Linux**: make the AppImage executable (`chmod +x __PRODUCT_ARTIFACT_PREFIX__-desktop-*.AppImage`) before running it.

The app works on the folder you open. On its first launch it asks which folder to open; after that
it reopens the most recent folder that still exists. **File → Open Folder…** (`Cmd+O` / `Ctrl+O`)
switches to another folder and **File → Open Recent** lists the folders opened before. The window
title names the open folder.

The app starts the workspace daemon for its folder, or connects to the one already running. Switching
folders attaches to the other folder's daemon and leaves the first one running. Closing the window
leaves the daemon running and the next launch reconnects to it; on macOS the app stays in the Dock, and
clicking its icon opens a new window on the same folder. If the daemon stops while the window is open,
the window offers **Reconnect**. With the CLI installed, `__PRODUCT_CLI_NAME__ daemon stop` in the folder stops it.
See [the workspace daemon](./sessions-and-daemon.md#walkthrough-the-workspace-daemon).

Secure conversations are optional. Enable them from an interactive terminal with
`__PRODUCT_CLI_NAME__ secure setup` and `__PRODUCT_CLI_NAME__ secure enable` after closing Robota sessions.
The secure desktop window is available on macOS only.
The app then opens on a locked screen. Choose **File → Unlock Secure Conversation…** and enter the
passphrase in the native window. Reloading or closing the window locks the conversation; an unsent
draft and attachment paths are discarded. To return to plaintext for **new** conversations, close
the current-version sessions and run `__PRODUCT_CLI_NAME__ secure disable` at a terminal. The sealed
archive remains. See [secure conversations](../../packages/agent-cli/README.md#create-a-keyring-for-secure-conversations).

## The first run

### Trusting the folder

Robota loads a project's own configuration only from a folder you trust. In a folder you have not
decided about, the desktop app asks **Do you trust this folder?** before it starts anything:

- **Trust folder** — Robota uses the project's own settings, hooks, skills and MCP servers.
- **Start Restricted** — the project's settings, hooks, plugins, skills, agent definitions, provider
  overrides and MCP servers are not loaded.
- **Quit** — nothing starts.

**Details** lists what the project would load. `__PRODUCT_CLI_NAME__ --serve --open` asks the same question in the
terminal before the page opens. The answer is the same trust decision `__PRODUCT_CLI_NAME__ trust` records,
described in [workspace trust](./sessions-and-daemon.md#workspace-trust). A folder that is not in a
Git repository has nothing to trust, so Robota runs there Restricted without asking.

### Connecting a model provider

If no provider is configured yet, the GUI shows **Connect a model provider to start.** in place of
the conversation. **Set up provider** walks you through the same steps as `/provider add` in the
terminal:

1. Choose a provider type: Anthropic, OpenAI, Gemini, a local server (listed as Ollama / LM Studio /
   llama.cpp), Qwen or DeepSeek.
2. Answer that type's questions: its base URL where it has one, the API key (the field is masked; a
   local server needs none) and the model, with a default offered.

The answers are saved as a provider profile in `<user-state>/settings.json`, and the conversation
appears without a restart. Add more profiles, or change this one, later in
[Settings → Providers & Models](#settings). The providers and their options are described in
[Providers](./providers.md).

### When the runtime cannot start

If the runtime stops before the window can connect, the window shows **The agent process stopped:**
followed by the runtime's own message, which names the fix. **Try again** starts it again.

## Using the GUI

The header switches between **Chat**, **Project** and **Usage**. The sessions sidebar is on the left;
the **Agents** panel appears on the right whenever work is running in the background.

### Sessions

The sidebar lists this folder's saved sessions, each with its name (or the start of its first
message) and when it was last updated. **New session** starts one. Click another session to
switch to it. A row's **⋯** menu (or a right-click) offers **Rename** and
**Delete…**, which asks first because it removes the conversation from your computer. `/resume`
opens the same sidebar. A session file this version cannot read is listed as one collapsed line
instead of disappearing.

Use **Search sessions** to match a name, first request title, recent reply preview or ID. The
sidebar searches the summaries in this folder. It never needs to load all the transcripts.
Choose **Waiting** for live sessions that need input or **Working** for active work. Press the
down arrow from the search field to reach a result, then Enter to open it. **Reset filters**
returns to the full list. The bell still counts waiting sessions outside the filter.

When the host reports activity, live conversations show **Working**, **Idle** or **Needs input**.
Otherwise a dot marks a live session. The bell counts sessions waiting for a decision, including
the current one. Tab to **Go to next** or the bell on the collapsed sidebar and press Enter to
visit the next waiting session in list order. Review the request there. Switching never answers
it. If you are the only person who can answer an open question, handle it before switching.
Use **Refresh sessions** to check for changes made from another window.

### Sending, stopping and queuing

Enter sends and Shift+Enter starts a new line. While a turn runs, the send button becomes **Stop**
(Esc also stops it). A message you send while a turn is running waits in a **Queued** strip above
the composer, where you can edit or remove it. Your draft is kept per session and survives a reload.

Typing `/` opens a menu of **Commands** and **Skills**. `/settings`, `/resume` and `/help` open their
screen at once; the other commands fill the composer so you can add arguments. `/help` lists the
keyboard shortcuts and every command.

### Attaching files

In the desktop app, the paperclip button or dragging files onto the composer attaches them as `@`
references to files in the project: up to 8 text files per message, 64 KiB each and 256 KiB in
total. A file outside the project folder, an image or another non-text file is refused with a
message. A browser cannot tell the page where a file is on disk, so there every file is refused with
_Only files inside this project folder can be attached._

### Model, mode and effort

The controls under the composer change the session without adding anything to the conversation;
each control's label shows the current value.

- **Model** lists the models you can switch to, grouped by provider, with a check on the current one.
  **Manage providers…** opens Settings.
- **Mode** is the permission mode, shown with a plain name and description. **Skip all checks** asks
  you to confirm first, because every action — file edits, shell commands and network access — then
  runs without asking. See [permission modes](./permissions-and-hooks.md).
- **Effort** offers Auto, Low, Medium and High, with the other levels under **More**.

A ring beside them shows how much of the model's context window the conversation uses.

### Questions and permission prompts

When the agent needs you, the question appears above the composer:

- **Allow _tool_ to run?** — **Allow** (1) or **Deny** (2); Esc denies. A file edit shows its diff
  first. A request from a background agent names the agent.
- A question with choices shows them as buttons (1–9). A destructive choice, such as deleting a
  provider profile, is set apart from the others and has no number key.
- A question that needs text shows a field and **Continue**; the field is masked for secrets such as
  API keys.

A new prompt ignores answer keys for a moment and never takes focus from a field you are typing in, so a
keystroke meant for something else does not answer it.

### Settings

**Settings** (the gear in the sidebar, `/settings`, or ⌘, / Ctrl+, in the desktop app) has five
sections, and every change applies at once — there is no Save button:

- **General** — language, output style and preset.
- **Permissions** — the permission mode, the sandbox switch, and the allow, ask and deny rules
  (remove one here).
- **MCP Servers** — turn a configured server on (approve) or off (reject), see its tools, and reload
  the servers. Revoking an approval and signing in are `/mcp` commands, and servers are added in
  settings files; see [MCP](./mcp.md).
- **Plugins** — turn installed CLI plugins on or off, or uninstall them.
- **Providers & Models** — your provider profiles: use, change the model, edit, test, duplicate or
  delete one, or add a provider.

### Project, work in progress and usage

- **Project** shows the folder's Git changes (click a file for its diff) and the project memory.
- The **Agents** panel lists background agents and tasks, scheduled tasks and the current `/goal`,
  with Stop, Pause and Resume where they apply. Selecting an entry opens its transcript and result.
  For a parallel run, select its group to **Compare results**. Read the status and preview for
  each attempt, then select one to inspect its output. **Back to group** returns to the comparison.
  A finished task marked **Needs permission** had a tool refused. Check its output before using it.
  For retained Git worktrees, run `/agent status` and follow the group's review instructions.
- **Usage** shows your token use and cost for the current session and for the last 7 or 30 days, by
  model. It is shown in the desktop app and in `__PRODUCT_CLI_NAME__ --serve --open`, not in the browser remote
  client.

### Keyboard shortcuts

| Key         | Action                                          |
| ----------- | ----------------------------------------------- |
| ⌘, / Ctrl+, | Open Settings (desktop app)                     |
| Esc         | Close a dialog or menu, or stop the current run |
| Shift+Tab   | Answer a pending question with the keyboard     |
| Enter       | Send the message                                |
| Shift+Enter | Start a new line                                |

## The GUI and the terminal together

The desktop app and `__PRODUCT_CLI_NAME__ --attach` both connect to the folder's workspace daemon, so you can use
the window and the full terminal UI on the same runtime at once. Each client is on its own session
and switches independently; two clients on the same session share its turns, prompts and background
tasks, and a message or prompt that came from the other kind of client is labelled, for example
_from the terminal_. The limits — four live sessions, the idle grace period — are in
[several sessions in one runtime](./sessions-and-daemon.md#several-sessions-in-one-runtime).

A `__PRODUCT_CLI_NAME__ --serve --open` runtime is separate from the daemon, so a terminal cannot attach to it.

## What the GUI cannot do yet

- **Attach images or other non-text files**, or attach anything from a browser.
- **Add or edit an MCP server.** Configure servers in settings files; Settings turns them on or off.
- **Create a schedule or a goal from a form.** Use `/schedule` and `/goal`; the Agents panel then
  shows and controls them.
- **Rewind to a checkpoint.** The GUI has no checkpoint list.
- **Run the terminal-only commands.** `/shell` needs a terminal; `/theme`, `/keybindings`, `/editor`
  and `/statusline` configure the terminal UI (the GUI follows your system's appearance); pairing a
  device stays in the terminal. Typing one of them in the GUI says what to use instead.
- **Show Advisor settings, or sandbox options beyond on and off, on a screen.** Use `/advisor` and
  `/sandbox`.
- **Install a signed desktop app on Windows or Linux.** Those installers are unsigned.

## Troubleshooting

| Message or symptom                                                                 | What to do                                                                                                                                                       |
| ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Workspace trust is required before headless startup (state: …)`                   | Plain `--serve`, or `--serve --open` whose terminal cannot ask, in an untrusted folder. Run `__PRODUCT_CLI_NAME__ trust --yes`, or add `--restricted-workspace`. |
| `Opening the local browser view requires an interactive terminal for its access code.`        | `--serve --open` ran without a terminal. Run it at a terminal, or use the desktop app.                                                                           |
| `__PRODUCT_DISPLAY_NAME__ CLI has no local browser files (dist/web). Use the npm CLI or the desktop app.` | With the standalone CLI binary, switch to [the npm CLI](#in-a-browser). From source, run `pnpm build` at the repository root. |
| **The agent process stopped:** …                                                   | Follow the message, then choose **Try again**.                                                                                                                   |

## Related

- [Sessions, Background Sessions and the Daemon](./sessions-and-daemon.md) — the daemon, attaching and workspace trust
- [CLI Reference](./cli.md) — the same commands in the terminal
- [Permissions and Hooks](./permissions-and-hooks.md) — permission modes and rules
- [Devices, Peers and Remote Control](./devices-and-remote.md) covers how to pair a browser and answer requests.
