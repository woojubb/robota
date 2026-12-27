# @robota-sdk/agent-gui-web — SPEC

## Purpose

The private shell composes a shared workspace over `@robota-sdk/agent-ui-web` for the
desktop application and the CLI's optional local browser. Each client has a distinct build.

## Contract

- **Host selection.** A desktop window requires the native bridge and its product identity
  comes from the installed build. A secure window accepts only its admitted session port
  and leaves folder trust to the native host. The CLI browser takes its configuration from
  the page and ignores desktop globals. An injected endpoint takes precedence over the URL.
- **Presentation only.** All session, command and permission logic lives in the sidecar; the app is a
  thin client over the selected transport and holds no domain logic of its own.
- **Loopback only.** The built page limits session connections to loopback WebSockets and hosts MCP apps
  through its own sandbox page. The sandbox admits app documents
  only when the browser enforces native network isolation, in addition to its separate content
  policy and opaque origin. Unsupported hosts retain the text result without executing the app;
  the sidecar address carries the launch token.
- Each consumer packages only its own renderer, assets and sandbox. A mismatched build must
  fail before replacing the client.

## Non-goals

- Ships no importable module.
- Does not supervise a sidecar process or mint tokens — the desktop app and the CLI do.
- The deployed browser surface reached over the internet (the paired remote) lives in `apps/agent-web`,
  not here.

## Design decisions

- Sharing presentation keeps interactions consistent. Choosing the entry during packaging
  prevents page properties or a missing preload from switching the client to another host.
- The dev server runs without the content-security policy, because Vite injects an inline preamble
  for hot reload that the policy would block; the built page always carries it.
- The Project panel shows nothing for checkpoints/rewind, on every host, including Linux. This is not
  a feature yet to build: `supportsWorkspaceProjectMutation` proves a project write stays inside the
  project only on Linux (walking `/proc/self/fd`), by design — there is no configuration that turns it
  on elsewhere, so a rewind list would either lie about what it can restore or offer a restore that
  silently fails. The same check gates project memory, but that section is NOT excluded: it shows the
  store's own plain unavailable message (off by default even on Linux; blocked on macOS/Windows the
  same way), because unlike checkpoints, memory can be true and on (Linux, opted in) and its command
  already had a working, catchable reply shape to reuse.
- The Settings screen's MCP Servers section has no add-a-server or edit-a-server form: the runtime
  has no command path that writes an MCP server's own configuration — `/mcp` only approves, rejects,
  revokes or signs a server in and out, never adds or edits one — so there is no function such a form
  could call without inventing a second, GUI-only way to change that file.
- The Agents panel's Scheduled group and Goal row read, pause/resume, delete and cancel — the same
  functions `/schedule` and `/goal` already run — but neither gets a GUI *creation* form: a recurring
  schedule's only path takes a raw cron expression with no structured alternative, and `/goal`'s only
  argument is the free-text objective, with no separate field for its optional iteration/no-progress
  limits. A form would have to either surface that raw syntax or quietly drop capability the command
  line keeps, so creating either stays text-only until the command itself takes structured arguments.
- The slash menu and the Help sheet list only what the GUI can actually run, and a handful of
  built-in commands are left off both on purpose, each for one reason rather than "not built yet":
  terminal presentation commands (theme, key bindings, editor, status line) are left out because the
  GUI follows the system appearance and standard shortcuts instead of offering its own; the shell
  command is left out because the GUI has no interactive terminal to hand it; ending a session is
  left out because that belongs to closing its window or tab (or deleting it from the sidebar), not
  to a chat command; and device pairing is left out because it is managed from the terminal until the
  owner decides whether a local GUI surface may handle pairing credentials. Typing one of these
  anyway answers with a plain sentence naming what to use instead, never a raw refusal.
