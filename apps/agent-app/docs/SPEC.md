# SPEC.md — Electron desktop host

## Purpose

The Electron desktop host is a thin desktop application (macOS / Linux / Windows) that drives a live
Robota session graphically. It attaches to the workspace's CLI daemon, a window-owned Computer Use
session, a natively unlocked secure session or an owner-authorized remote task. The shell owns the
window and loads the desktop build of `@robota-sdk/agent-gui-web` through its native bridge.
The installer includes exactly the selected platform runtime and needs no external CLI installation.

## Contract

- All session/command/permission logic lives below the wire, in the CLI runtime reached through an
  authenticated host connection. Only native consent in a trusted local workspace can authorize a
  separately installed Computer Use server for a temporary session. The window owns this session so
  its authority never passes to the shared daemon or survives disconnection. The GUI never imports
  `@robota-sdk/agent-framework` or `agent-core`. The wire protocol and session contract belong to
  `agent-transport` and `agent-interface/transport`.
- A personal skill can start only from a native text selection in the main frame of a trusted, plain
  local conversation. The owner edits a separate draft and approves the exact steps for all workspaces
  in a native dialog. A change of folder, document or session invalidates that draft. The chat renderer
  has no skill-writing channel. The CLI checks trust again and owns validation and storage.
- The renderer receives only a loopback endpoint with a local nonce, and in a secure conversation no endpoint at all. Remote issuer and operator credentials stay in the main process, bound to the owner-selected HTTPS task and session; remote task paths never confer access to the local filesystem. Remote permission approval requires a native owner decision and a separate scoped operator credential, never a renderer response or model text. Invalid remote configuration refuses startup rather than selecting a local runtime.
- The transport closes any connection that does not present the correct token (constant-time compare)
  before emitting any session data, closing the otherwise-unauthenticated loopback port against a
  co-resident browser page. This contract is owned by `@robota-sdk/agent-transport/ws`.
- A secure conversation starts no plain daemon and exposes no socket. The passphrase or recovery key is
  typed only into an isolated, product-owned native window, never into the renderer; the shell proves or
  starts the folder's certified runtime and hands the page one message-port relay of that session. Only a
  native dialog decides folder trust or accepts an imported conversation. Closing or reloading the window,
  screen lock, suspend and quit lock the session, and while a lock is unconfirmed the app refuses to unlock,
  close or quit. It runs on macOS only; elsewhere the window refuses and points to the secure CLI.
- The renderer is hardened: context isolation, no Node integration, sandboxed, loads only local
  content, a CSP restricted to `self` plus the loopback WebSocket origin, and navigation/new-window
  lockdown — so the nonce-holding renderer cannot carry the session to an external origin. The only page
  the renderer may frame is its own bundled app sandbox page, which keeps its own policy (no network
  connections, only its own inline script) instead of the renderer's. The sandbox runs an app only where
  the engine enforces native network isolation; elsewhere the view says why and the text result stays.
- The packaged app can be neither borrowed to run another program's code nor driven from outside: no Node
  entry point, app code only from its asar (integrity-checked on macOS and Windows; on Linux the AppImage or deb
  install is not writable by the user, which is what keeps the asar unaltered), and no remote debugging (no fuse
  covers it, so the app refuses to start when asked for it), because a program of the same OS user must not reach
  the main process that holds the remote credentials. A development launch keeps these doors open, since tests drive it through them.
- The daemon belongs to the folder the person opened, not to the window or to the folder the app
  process happened to start in: every CLI run happens in that folder, closing the window or switching
  folders leaves its daemon running, and reopening the folder reattaches to the same daemon and its
  conversation. In a folder not trusted yet the window
  asks the person before any daemon starts (trust it, start Restricted, or quit), because the daemon has
  no one to ask and would be refused; whether to ask is the CLI's answer, never the shell's guess. When
  the daemon cannot be started, the window still opens and shows the CLI's reason (which names the fix)
  instead of hanging. When the daemon stops while the window is open, the window keeps the conversation
  visible and says so in a banner above it rather than sitting disconnected or hiding the conversation,
  and offers to reconnect: the shell asks the CLI again, re-points the page at whatever daemon it
  answers with, and returns to the session the person was in.

## Non-goals

- Does not auto-update itself.
- No `agent-framework`/`agent-core` runtime dependency — the daemon owns the runtime.
- Does not supervise or stop the daemon; its lifetime is the CLI's to manage.

## Design decisions

- Packaging embeds the configured platform CLI because the window delegates workspace trust and daemon
  ownership to the CLI; a serve-only host cannot fulfill that contract. The desktop shell and bundled
  runtime report one artifact version, while the runtime retains its source version for diagnosis.
- The packaged main process is one bundle, not collected `node_modules`. A generated product reaches each published
  SDK package under its own scope's alias and under the real name the published code requires; a package directory
  holds one name, so the other would be missing, and a package loaded through both its CommonJS and ES module builds
  would have two identities. The bundle's entry imports only the remote debugging refusal, so no other module is
  evaluated before a refused launch exits.
