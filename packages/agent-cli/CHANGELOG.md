# @robota-sdk/agent-cli

## 4.8.3
### Patch Changes

- ff503b0: Use the same settings, MCP entry checks and event grant formatting as the SDK. A request for project-local settings fails when only user settings are available. Grant output keeps the principal value private.

## 4.8.2
### Patch Changes

- 0e0c09c: Keep local configuration paths and host error details out of embedded MCP views in the CLI browser and desktop app. Permission prompts still identify the requested tool.

## 4.8.1
### Patch Changes

- a191f27: Keep app-only MCP tools out of the model's tool list even when views are disabled. Desk also checks the current audience before calling a locally approved read tool.

## 4.8.0
### Minor Changes

- c4a5c98: Run `robota native` to start your installed Claude Code in the current directory. It handles authentication and conversation directly, including an existing `CLAUDE_CODE_OAUTH_TOKEN`. Run `robota native auth status` to check its account. Your Robota provider and billing profile stay unchanged.

### Patch Changes

- ab2f9a9: A local read grant cannot override an app-only audience reported by the MCP client. Local read checks apply during registration and again before dispatch.

## 4.7.3
### Patch Changes

- 0fa29ae: Open workspaces even when the profile path is too long for a local socket. On Windows, a served process can exit when its parent has left diagnostics unread.

## 4.7.2
### Patch Changes

- b9f47a7: Secure sessions can confirm a lock when conversation updates are already in transit. No changes to your configuration are needed.

## 4.7.1
### Patch Changes

- d3ce97c: The browser and desktop workspaces now follow the system appearance with a neutral palette. A shaded row and heavier title mark the current session so it stays easy to find without a bright accent.
- The desktop app ships its own renderer and platform runtime. It runs without a separate CLI installation. The npm CLI includes an optional local browser view for `--serve --open`. The standalone terminal executable now explains when the view is unavailable before starting a server.

## 4.7.0
### Minor Changes

- 3c8f572: Show the required API key reference for the native runtime. Setup and profile selection report incompatible subscription credentials before changing your current profile. Sign in directly with Claude Code to use your subscription, or configure a Console API key for Robota.
- 3b0de0b: The CLI and the desktop app's bundled runtime now check for incompatible provider credentials during setup. A saved profile that needs a different credential explains how to recover before connecting.

## 4.6.0
### Minor Changes

- de25fbc: Run the same prompt in separate Git worktrees with `/agent parallel --compare`. Use `/agent status` to find the results and retained worktrees in launch order. In the graphical workspace, compare results in the Agents panel and filter sessions to find the ones waiting for you.

  Confined shell commands and goal checks get a private temporary folder. Use `"$TMPDIR"` on macOS for temporary files.
- 4a2a352: A store or migration publishes its presence only once it holds the marker. An old presence or migration folder with no readable marker remains unknown regardless of age. Move the folder aside only after confirming that no process on any host still uses that state root.
- a7e8d0a: Use `/skill-manage [name]` to review, replace, disable or re-enable a personal procedure for future sessions. The native desktop host can save a reviewed procedure through the same local library in a trusted workspace.
- e3a3f40: Desktop hosts can start a temporary Computer Use session with a user-selected local MCP server. The session checks workspace trust on each tool call and closes when its host disconnects.
- 522d2df: Use `/skill-save --last <name> <description>` in a local session to review the latest reply, replace the steps if needed and save a personal slash command for future sessions.
- 406d6dc: Use `/skill-save` to review and save a procedure as a personal slash command for future sessions across workspaces.

### Patch Changes

- c363a1c: MCP server approval, MCP skill consent and hosted desktop authority writes refuse a competing writer. When a local writer dies holding its marker, the next write can proceed without manually deleting its lock.
- 0e61326: The workspace-root broker releases a checkpoint writer when its client disconnects, even if the process id is reused. The synchronous client now uses `holdWriter` on a dedicated connection in place of a one-shot `acquireWriter` request. If the CLI reports that an older broker cannot hold checkpoint writers, end the process started with `--internal-root-broker` and rerun the command.
- 1e729cd: Bound pending replies when a client of `mcp serve` or `acp` keeps sending without reading. Keep reading both stdout and stderr to avoid a disconnection. On Windows, cleanup registered during the final stderr flush now runs before a handled protocol exit.
- fb055d7: If another machine takes a session after the initial check, `session release` leaves its marker in place and explains how to confirm a release. Even with `--force`, the CLI must first ask before removing a marker whose owner it cannot check.
- 818df6f: The credential backend, host and device identities, and device mesh keep their lock while their process is paused. The next writer can take a local marker as soon as its owner exits. A waiter that runs out of time leaves the holder alone.
- 96ceac6: Show the installed sandbox's live confinement rules in doctor so that the report matches the shell tools.
- d3e5340: Share the trust prompt's spelling of invisible characters with desktop folder labels, missing-folder messages and window titles. Opening a recent folder still uses the exact path.

## 4.5.0
### Minor Changes

- 89bc076: A host that embeds the CLI can say how long a client of a secure runtime's control socket may take to complete the handshake of its link: `linkHandshakeTimeoutMs` in `IStartCliOptions`. It holds for the runtime's spawner and for its owner. It is a whole number of milliseconds from 1 to 2147483647; the start refuses any other by that name. Without it, a client has ten seconds.
- e1dfdc3: A host that embeds the CLI can say how long the workspace-root broker may stay silent on a request: `brokerTimeoutMs` in `IStartCliOptions`. It holds for every request of the process: workspace trust, a secure attach, the folder a secure runtime serves, MCP servers and launch links. A host of the desktop controller says it in `IDesktopCliControllerOptions`, for the approval of a folder. It is a whole number of milliseconds from 1 to 2147483647, or 0 for no limit; any other is refused by that name. Without it, a request has ten seconds.
- 0414832: A host that embeds the CLI can say how long a subagent worker may take to report that it is ready: `subagentReadyTimeoutMs` in `IStartCliOptions`. It holds in every mode. It is a whole number of milliseconds from 1 to 2147483647; the start refuses any other, 0 included, by that name. Without it, a worker has thirty seconds.
- c58c4cf: When a session fails to shut down or takes longer than five seconds, the CLI names it on stderr because the end of a turn may be missing from the saved session. This covers a session an editor replaces and every session of `--serve`, including its first session and a run with `--no-session-persistence`. The runtime waits for its first session only once. A host's `leaveTimer` applies to that wait too.
- 6b06d2b: A supervised session that was too busy to read a control request which had arrived in time answers it instead of hanging up, and a client reads a reply that has arrived before it gives up on it. On Windows, where a pipe is looked at every 10 ms, what arrived since the last look can still be missed. `session list --format json` marks a session whose control did not answer in time with `timedOut: true`; its control still reads `unavailable`.
- 63bb966: Each write that the CLI's own source makes to stdout or stderr now leaves through one of two files, or on a stream that one of them hands out for a named use. A test refuses the ways around them that it knows by the names in the source.

  The first file is for what a person reads, and removes the control sequences of what the text quotes. Among what goes through it are the error with which the terminal interface ends the CLI, the questions before a start, and the text that `daemon`, `usage` and `session list` print, also when it goes to a pipe or a file. A link whose words hide its target, or a sequence that rewrites the line above, comes out as plain text there. The words stay, unless a sequence among them is never closed: then the rest of its line goes with it. A tab between words becomes a space. Characters that change the direction of text stay.

  The answer of a print run (`-p`) as text goes through this file when stdout is a terminal, so a sequence that the model's answer holds, a color among them, is not obeyed there. A program that runs the CLI in a pseudo-terminal gets that text too; one that needs the answer as the model wrote it reads it from a pipe, or asks for JSON.

  The second file writes as it is, for a program. Among what goes through it are the JSON of `usage --format json` and `daemon status --json`, the answer of a print run as JSON, or as text to a pipe or a file, the protocol of `acp` and `mcp serve`, and the errors that the headless entry, the broker entry and the delivery of `acp` report to the process that started them. In `trust status --json`, `workspace` is the exact path, while the source rows are the lines a person sees. In every trust state it also holds `folder`, the same path as a person is to read it; `askable` alone says whether a person can be asked to trust the folder. The question that `createDesktopCliController` hands to `chooseTrust` names the folder by it, and `approveTrust` still gets the exact path.

  From some names nothing is removed, for example the folder and the sources of a trust decision, the title of the session that `-c` asks about, the machine that `session release` or `secure migrate` names, and the MCP server in the notice that a scope is missing. In them, a control character, a format character, a line separator, half of a surrogate pair, the empty Braille pattern, and a character that Unicode has a display ignore by default are written out as in `<U+001B>`, and so is the `<` of a `<U+` that the name itself holds. The exception is a joiner, a non-joiner or a variation selector in one of the places that the CLI knows for it, for example a selector in an emoji, a non-joiner between the letters of a Persian word, or a joiner after the virama of a Hindi one. There it stays, and where it shapes nothing after all, it shows as nothing. Anywhere else it is written out, in a few ordinary names too, such as one with a joiner in Khmer. Every space that has a width stays too. Letters of a script that is written from right to left order the line as they do anywhere, and two different names can still look alike.

  This says nothing of what other code prints in the same process: a library, Node itself for a warning of the process or a crash, the launcher when the CLI does not load, or the check of the Node version in front of the bundle.

  A question that nobody answers, because of Ctrl-C, Ctrl-D, an input that ends or cannot be read, or an output whose reader is gone, now ends `doctor --repair`, `--reset`, `trust grant`, a start that asks about trust, a resume that asks about a session, `secure disable`, `secure enable` and `secure migrate` with exit code 1. That holds whether the question stands on a terminal or in a pipe, and also when the same Ctrl-C ends the rest of a pipeline. One line on stderr says that the question was not answered, or why the answer could not be read, and then what was done and what was not. The exit code is 4 where `secure enable` or `secure migrate` had repaired a swapped sealing key before the question. `session release --force` ends at its question too when Ctrl-C or Ctrl-D leaves it; before, it took that for a no and went on to the marker of the other store.

  An answer to one of these questions is a line that Enter ended. What was typed without Enter is no answer when the input ends or the terminal goes away, and was none before.

  A question on one stream can be answered when only the reader of the other is gone, as with `secure enable` and stdout in a pipe. The command then does what was agreed to, and what it still says on the stream without a reader is lost. Before, it ended as a crash at the question.

  Before, a question on a terminal ended `doctor --repair` with 0 and no word, and the other commands with 1 and the name or the message of the runtime's own error. With the question in a pipe, those of them that ask there ended with 0 and no word at Ctrl-D, and by the signal at Ctrl-C. A question on a pipe whose reader had gone, as with `trust grant` in a pipeline, ended the command as a crash, with 7 and a stack trace.

  The last question of `secure enable` and `secure migrate`, whether the migrated sessions are yours, was another case: the command said that nothing was changed, and went on as after a no. Now the line says that the migration is done and that the sessions are not marked as yours, and `secure enable` stops before it turns secure conversations on. No session starts until `secure enable` has run again; it goes on from there and does not ask about those sessions a second time.
- 45cb3c9: A host that embeds the CLI can set a deadline for the runtime that `daemon start --spawner-fd` starts: `forwardedStartDeadline` in `IStartCliOptions`. Without it, the runtime has twenty seconds to become ready.
- 799109c: Embedding hosts can set `mcpStartupTimeoutMs` in `IStartCliOptions` to limit each MCP session's startup independently of tool calls. The default is ten seconds. A stdio authority can still shorten that limit.

  Desk applies its startup limit once, to the session. Only cleanup remains bounded by the stdio authority's two-minute maximum.
- ffee09f: Set `mcp.callTimeoutMs` to a whole number of milliseconds from 1 to 2147483647. The same range applies to `mcp.autoBackgroundMs`, which also accepts 0 to disable background handoff. A call limit of 0 or a value above the timer maximum could end a call immediately. At startup the CLI now reports the file with the invalid value and ignores that file's entire `mcp` object.
- 056dab5: `HostedOrganizationControl` takes `scheduler`, which drives its sweeps, the time a provider gets and every limit of an action, and the limits of the gateway in front of it. Without one they run on Node's timers, as before.
- 23b6502: `--serve` writes `WebSocket listening on ws://127.0.0.1:<port>` to stderr once its WebSocket listener is bound, without the token.

  A hosted runtime started with `--serve` prints its address only when its worker serves, and a client that connects then is not dropped. It waits for the line above, so the pinned worker artifact must be a CLI of this version or later. `serve.workerPort` accepts `0`: the worker's system chooses the port.

  A host that embeds a hosted runtime can give it a clock with `hostedRuntimeClock`. The option `now` of `HostedRuntimeController` is replaced by `clock`, which carries the timers too. `IE2BTaskWorkerOptions`, `HostedDesktopGateway` and `HostedDesktopWorkerPort` also accept a `clock`.
- 1ad6eff: `--http-port 0` and `--observer-port 0` are accepted: the system picks a free port, and the line on stderr that says the listener serves names the bound address.

### Patch Changes

- ab467bd: A subagent that commits its work in its own worktree no longer loses it. An empty `git status` made the worktree count as clean, so it was removed and its branch deleted with the commits on it. It is now kept like one with uncommitted changes, and the result names its path and branch and says how many commits it has.
- efd9c19: `mcp login` takes a client secret or a pasted redirect URL that is typed at a terminal only when Enter ends it. Ctrl-D, or a terminal that goes away, cancels the question; before, what was typed so far was taken as the answer, the question waited without end, or the command crashed on the read error. A secret piped in without a line break is still taken when the pipe ends, but not when the pipe breaks before that.

  The keys at these two questions now do what they do where a passphrase is typed. Arrow keys and other keys that send an escape sequence, keys pressed with Alt, Tab and the other control characters are ignored, and so are the marks some terminals put around a paste; before, they became part of the hidden value. Escape is ignored too, together with the character typed right after it, or with more than one when that character is `[` or a capital O. Ctrl-U clears the line; before, it became part of the value. Backspace removes a whole character, also an emoji. A value that is too long is refused when Enter ends it, so it can still be shortened; before, the question ended at the first character too many, and the rest of a long paste could reach the shell.

  Where a passphrase, a recovery phrase or another line is typed at such a question, an arrow key pressed right after Escape or together with Alt, and F1 to F5 on the Linux console, no longer leave characters in what was typed.

  A secret piped in is still taken character for character. A character outside ASCII that arrives in two parts, typed or piped, is no longer garbled.
- 708d4cc: A passphrase, a recovery word or a yes that is asked for at the terminal itself ends as cancelled when that terminal goes away. Before, the question waited without end or the command crashed on the read error. What was typed without Enter is not taken.
- 2b1f808: The device mesh says why an attempt to link a device was refused, no longer only when a relay is needed: a failed handshake, a connection that ran out of time and a device revoked while it was being linked are said too. Each kind of refusal is said once per device until that device links, so a device that keeps trying does not repeat itself.

  A device mesh that could not start closes what it had started before it says so. It waits for the TURN relay this device runs to be closed, so another session can open the mesh on the same port at once.

  When a linked device stops reading, the mesh names it and explains why it disconnected. A message or file interrupted by that disconnection reports the same reason. Replacing a link or closing it normally stays quiet.
- 42153f0: The composition code of `/devices` can give the source that draws the recovery phrase of a new identity. The product gives none, so `/devices init` still draws 256 random bits for each phrase, and no command, setting, file or environment variable reaches the source.
- 8a2d7c9: On Windows a request to a background session waits for a free control pipe until its caller's deadline, and a session that is there but offers none in time is out of time instead of unavailable, in a listing too. Without a deadline the wait has its two seconds as before.

  The search for a workspace's daemon (`proveWorkspaceDaemon`) is the exception: it waits for a free pipe as long as the whole search may take, five seconds by default, and then ends as timed out. It gave up after two seconds and reported an unproven registration.

  An API request to the loopback GUI server is no longer cut off when its handler takes more than ten seconds: the limit on a silent client ends with the body. `startLoopbackGuiServer` takes that limit as `bodyTimeoutMs`.

  A failed runtime start waits for the end of the process it killed until the caller's deadline when that is later than its two seconds, and a broker start looks at an endpoint left behind for as long as `requestTimeoutMs` says.
- a71e846: `/exit`, a restart and a workspace move from the terminal shut the CLI down properly on Windows: the session is closed, what it started is ended and the exit code is 0. The CLI used to send itself a signal there, which ended the process at once with exit code 1.
- 509da5b: A background session or daemon that dies while it starts is reported with everything it wrote to stderr, however slowly that arrives. A secure one that dies before its key exchange now says why too, instead of only that the exchange did not complete.
- 4bbc0b7: On Windows, a hosted posture is now refused with the reason: it needs a Linux or macOS host. Before, the refusal blamed the deployment file. An external event grant file that is a link is now refused on Windows too, as on other platforms; before, it was followed. On Windows the external event audit trail of a supervised session rotates when it is full; before, every record after that was dropped.
- a5c243f: Every MCP server that was approved before this version asks for its approval once more. The identity an approval belongs to no longer covers the `timeout` of a server definition, which was read and shown and never applied to a connection.
- 27ecffb: On Windows a trusted folder that is opened through its 8.3 short name (`C:\Users\RUNNER~1\...`) is recognised as the folder it is, for trust, project settings and plugins, output styles and the workspace daemon.
- 900446f: Two language changes made in the Settings screen at once, as two windows can while a session starts, no longer end the session both are connected to, and no longer leave later commands unable to restart it.
- cbd06bd: When something cannot be sent to the device connected through `/remote-control` and the connection is dropped for it, the conversation says why. Until now nothing was said.
- 8aa7781: On Windows `secure enable` says that secure conversations are unavailable there, as every other command already did, instead of asking for a workspace-root adapter. `secure migrate` and `secure compact` say the same where secure mode is already on: they went ahead, and a migration stopped short with the blame on the state folder. Creating and checking a keyring and `secure disable` work as before.

  On a platform other than macOS, Linux and Windows, a start with secure mode on is refused with the same words, except for the `secure` commands. `secure enable` already refused there.
- 67cad7e: A secure runtime writes the reason it refused to start before exiting, and reports a failed exchange to its launcher before closing the pair. The reason could previously be lost if the launcher saw the close first or the process exited with the message still queued.
- 6506266: `acp` and `mcp serve` end as after a normal close, with exit code 0, when a hook of yours is still running after their client went away. The session gets five seconds to shut down; one that needs longer is left and named in a line on stderr, where the run used to fail with "session shutdown timed out". A shutdown that itself fails still ends the run with an error. When the run had already failed for another reason, that first reason is the one it gives, and what then also fails is a line on stderr.

  - After a normal close the client gets five more seconds to take what was already written for it. What it has not read by then is left, with a line on stderr and still exit code 0. A run that fails gives its client the same while for the answers it is still owed, and then for the reason, before it exits with code 1.
  - On Windows a client that stops reading while it keeps the pipe open no longer stops the process, neither while `acp` or `mcp serve` still serves it nor when it leaves. In the compiled binary a process warning, or what a library prints with the console itself, can still wait for that client.
  - A client that has closed its end no longer crashes the process or fails the run, also when it goes in the middle of an answer: the exit code is 0. Output that is lost for another reason, such as a full disk behind a redirected stdout, ends the run with exit code 1 and a line on stderr.
  - When an editor cannot load a session, it is told why, also when that session then fails to shut down.
- b974865: A language change from the Settings screen is written only by `/language`, so an organization's `blockedCommands` and a host's remote-command policy always apply to it. While a served session was still starting, the screen wrote the settings file itself, past both. It now answers that the session has to start first.
- f5deb8d: Removing a permission rule in the Settings screen is now bounded by what bounds `/permissions`. It ran past an organization's `"blockedCommands": ["permissions"]` and past a host's remote-command policy, so a `deny` rule could be deleted where the command was refused. The screen now runs `/permissions remove`, keeps the rule when that is refused, and shows why. Like a change of the permission mode, it is refused while a turn is running.
- 427ce8c: `startPlainRuntime` resolves to `{ id, eventPort? }` instead of the id: a runtime that was handed event grants reports the loopback port it serves them on, so a launcher can leave the choice of a free one to it.

  A background session or daemon that is ready no longer gives up after ten seconds when the command that started it is slow to answer: it waits for as long as that command is there, and so does a secure one for the environment its launcher admits. A certified launch lists the runtime it started under its caller's deadline, and reports one that did not answer on its control in time as that, not as having no live registration.
- ab467bd: An editor that starts the agent over ACP may name the directory with a Windows 8.3 short name: `session/new` is accepted whichever spelling of the directory it carries.
- 617bb8c: `user-local` uses the format the command selected when writing its answer. A script that asks for JSON after `--` receives the same JSON as one that puts `--format json` before it.
- 6ec7837: On Windows a background session or daemon goes on after the command that started it returns, one whose process is gone is listed as dead, a refused attach ends at once, and the saved sessions of a folder are found when it is opened through its 8.3 short name.
- 25c2c66: On Windows `session attach`, `--attach` and `session release` ask their question on the console. Before, they were cancelled without asking, so a background session could not be attached to there.
- 60a5220: On Windows a background session's control reads what has already arrived before it says that the other side is out of time, as it does on macOS and Linux. A request or an answer that came within the last ten milliseconds could be taken for none.
- 3b87159: On Windows every project settings path the CLI names has the same separator: the shared `.claude\settings.json` files are listed as the product's own are, in the trust preview, the notice of a Restricted start, `doctor` and the origin of an MCP server. An MCP server defined in one of those shared files asks for its approval once more. A subagent's Git worktree reports its repository root in the form of its other paths. Exported telemetry content masks the home and workspace directories however a Windows program writes them: with `/`, with `\\` inside JSON, in another letter case, or by the long name of an 8.3 short one.
- 9ccbb5f: On Windows, a file or a session another session or device sends is accepted once you approve it. Before, every one was refused. What arrives is kept in directories made private to your account, wherever the state directory lies; one that is already there and open to another account is refused by name. `assertWindowsPrivatePath` takes `inheritedAccess` for a directory that is private by what it inherits.

## 4.4.0
### Minor Changes

- 903ad66: Whether another process has a session open, runs a migration or owns a scratch folder is asked of a lock that process holds, and no longer worked out from its pid and start time. A session, a presence or a scratch folder a killed process left is free at once, also in the next container of the same machine, and one whose process runs is never taken.
  
  `session release` removes a marker whose holder has ended on its own. `--force` also removes one that may be open on another machine, at your terminal and after a yes. A session open in a process on this machine is never released, forced or not: the answer names the process to stop.
  
  A session another process has open is refused as "is open in another process (pid N on HOST)", and one whose marker this machine cannot check as "may be open on another machine (HOST)", with the release command. `secure migrate` lists the processes it cannot check with the host their marker names, and no start time.
  
  Markers, presences and scratch folders an earlier version left read as unknown: a session answers "may be open on another machine" until it is released with `--force`, and a leftover presence or migration marker stands until its folder under `presence/` is removed by hand.

## 4.3.1
### Patch Changes

- 3990626: `--goal-max-iterations` and `--max-turns` each refuse a value that is not a positive whole number, before anything runs, and the message names the option that was given. `0`, a negative number, `1.5`, `1e3`, `3x`, `abc` and an empty value are refused; previously `--goal-max-iterations 0` was reported as an invalid `--max-turns`, and `1.5`, `1e3` and `3x` were cut to `1`, `1` and `3`. A valid value, `05` included, works as before.
- 362e190: A goal's checks, commit and pull request no longer use git settings the agent changed. git runs programs its settings name, such as a clean filter, and the CLI runs git outside the sandbox. When a setting of the repository was added, changed or removed since the goal started, the goal does not end satisfied, nothing is pushed, and the message names the setting. A few common ones that name neither a program nor a place, such as `user.name` or `pull.rebase`, may change. A goal continued with `--goal-continue` is held to the same settings. The CLI runs no hook of the repository for a goal. A goal with `--goal-check` or `--goal-pr` now needs git 2.26 or newer.
- Corrections that come with the released SDK:
  
  - A quote, a backtick or `$(` in a shell comment no longer hides the commands on the lines after it from your deny rules and the critical-path check.
  - A provider call is no longer cut off after 120 seconds while its stream is alive, for example while the model thinks.
  - A goal whose tool calls are all refused stops at the no-progress limit instead of using up its iterations.
  - `Grep` finds the files that globs such as `*.{ts,tsx}`, `**/*.tsx` and `src/**/*.ts` stand for; before, it found none and said so.
  - While the OS sandbox confines commands, the model is told where they may write and whether they have network access.

## 4.3.0
### Minor Changes

- 3bf1437: `--goal-check <command>` ends a goal only when the command passes: Robota runs it itself when the agent reports the goal done, and a failure goes back to the agent. `--goal-pr <base>` pushes exactly the checked commit and opens or updates a pull request that states what was recorded: commit, model, tool calls, cost, checks and limits. `--goal-continue` with `--resume` or `--continue` goes on with an interrupted goal.
  
  A `--goal` run exits 0 only for a satisfied goal: an interrupted run, and a completion report that was refused or invalid, no longer count as success. `--output-format json` prints one JSON line with the goal, the last reply, the tool calls and the cost.

### Patch Changes

- With `git` in the OS sandbox's `excludedCommands`, a line like `git add . && git commit -m "fix"` runs on the host as documented, and a git write refused inside the sandbox says why, so an agent can commit its work. A shell command killed from outside is reported as a failure instead of exit code 0.

## 4.2.4
### Patch Changes

- 29dbddc: Add `robota desk serve` to connect declared, local read-only MCP services to a paired Desk with exact per-call approval and one-shot execution receipts.

## 4.2.3
### Patch Changes

- 69fe468: Adopt the published SDK foundation versions in the CLI and its local companion packages.

## 4.2.2
### Patch Changes

- Adopt the updated terminal and web UI SDKs and use API-key authentication for the native runtime.

## 4.2.1
### Patch Changes

- 70ba986: Bind native runtime subscription credentials to the official API. The owner-local source fixture uses an explicitly approved loopback endpoint and a dedicated credential reference.
- db6d452: The CLI runs on the redesigned SDK. Effort follows the serving provider: the CLI keeps no default level of its own, passes the level you chose (flag, environment, settings or preset) and has headless results report the level the provider applied. A model whose context window nothing states now gets one notice at startup that names the profile key to set, `options.models["<model>"].contextWindow`, and usage then shows tokens without a maximum. `groq` and `vercel-ai-gateway` join the provider types of `--configure-provider` and `/provider add`; an `openai` profile pointed at another endpoint reports tokens and an unknown cost instead of OpenAI's list price. `/cost`, `usage` and live telemetry read each call's one recorded cost: billed and estimated amounts are summed and an unknown cost is counted as unpriced. Short model names in agent definitions (`sonnet`, `haiku`, `opus`) resolve for Anthropic only, and a name meant for another provider is refused. A managed provider in a run that keeps no journal is refused at start, with the reason. With the native runtime, a conversation beyond four open ones in one process is refused instead of ending the oldest idle one, its private transcript lives in the connection's own directory of the session's journal directory, and a restart position an earlier build saved is not resumed.
- 084062c: The CLI no longer stores a monthly cost budget, so `/cost budget` reports that budgets are unavailable on this host and the trust preview no longer lists a budget file.
- 0414d7d: The CLI no longer knows the owner-local native fixture: a variable that carried a former fixture name is an ordinary variable, and a profile of the native type without an install root is refused when its provider is built, with the entry's own words for naming one.
- 090d697: The live metric no longer prices a call from the global price registry: a complete call with no recorded billed or estimated cost is counted as unpriced.
- bdb515f: An entry adds providers to the product's own set through `providerAdditions`, which every provider-listing site, the subagent worker and the child and restart environments share, and which leaves the set the product's own so child-process subagents still rebuild it. The native runtime is offered by the published entry only where its install root is configured, and the root now reaches daemon children, subagent workers and directory-change restarts. The restart storage of a managed run is decided once beside the execution journal's store.
- 823b32b: A CLI run now closes the managed run's helper provider when it ends, and a print-mode run also closes the provider connection host on exit.
- ad62c1a: In the terminal UI, short model names in agent definitions and fork skills now resolve as they do on the other surfaces. Switching to a provider profile the session cannot take is refused by capability, with its reason, instead of being reported as an unknown provider.
- 7650cf9: Continue a saved native-runtime session across Node CLI processes using its verified checkpoint. Preserve legacy managed journals when secure activation cannot safely move them.
- 6dfc150: Effort is read from the serving provider when asked. `Session` and the framework's `ICommandSessionModel` expose `getModelEffortCapability()`, the effort levels the provider declares for the active model. `/effort` reads that capability and the session's selection when it runs, so its choices follow `/model`, a level the model lacks is refused with the supported list, and a model with no effort entry reports that it has no effort levels. `createEffortCommandModule()` takes no capability.
  
  `@robota-sdk/agent-framework` removes `resolveModelEffort`, `IModelEffortResolution`, `IModelEffortInputs`, `TEffortDisposition`, `TEffortSource`, `ICommandEffortAdapter` and `ICommandHostAdapters.effort`. The headless runner and channel option `effortResolution` becomes `reportEffort`, which reports the session's effort resolved by its provider. The CLI folds its own effort sources and no longer imports the framework resolver.
- b5bf8af: Live provider cost metrics include the reported prompt-cache reads and writes in their per-request estimates.
- 0c0b890: Export verified provider charges as a separate live cost metric, including zero charges. Prefer the trace's observed estimate or explicit unknown value when an estimate is needed.
- 64a111b: Print mode and the interactive terminal run a managed-run provider like `--serve`, `acp` and `mcp serve` do: each composes the execution journal and the configured helper provider and hands them to its session, instead of refusing the provider at startup.
- 17046ca: Keep a native-runtime conversation going after a tool whose result carries attribution, as every MCP tool result does: only the system text and the new prompt are sent to the native runtime, so only they must be plain text.
- f0946e8: The CLI can use a verified user-installed native runtime on macOS when a profile selects it with a credential reference and the user sets its install root.
- 1fddde9: Keep a native conversation usable when an exact cancellation result arrives late, provided the turn had no tool activity or outstanding host work.
- 6dfc150: Continue a native conversation after a verified permission or input rejection (HTTP 403 or 422) before any tool work. The host records a fixed failure message with the HTTP status.

## 4.2.0
### Minor Changes

- ae94749: `startCli({ providerDefinitions })` and `startCliEntry` accept definitions whose provider runs its own agent loop (a managed run), and the sessions served by `--serve`, `acp` and `mcp serve` run its turns through the durable execution journal. Such a session leaves out the commands that start subagents (`/agent`, `/fork`, `/schedule`, `/monitor`, `/loop`) and says so on startup, and starts without an effort setting unless you chose one. Print mode and the terminal UI refuse a managed provider at startup, naming the served surfaces; a model fallback chain configured for it stops the start; and a subagent, workflow, advisor or eval run refuses to build one, with the reason, instead of failing later. The package's source entry can now be imported by another source entry under the `product-source` condition.

## 4.1.0
### Minor Changes

- 5c501bb: `@robota-sdk/agent-cli/desktop-host` no longer exports `approveDesktopTrustCandidate`, `prepareDesktopRestrictedRoot`, `retainDesktopRestrictedRoot`, `assertDesktopRestrictedRoot`, `releaseDesktopRestrictedRoot` and `desktopConversationMode`. Each sent one request to the workspace-root broker or read the conversation mode file, and there is no replacement export. `createDesktopCliController` still approves the prepared candidate itself when no `approveTrust` is supplied, and the parsers and the content security policy are unchanged.
- eff2dab: `@robota-sdk/agent-cli/desktop-host` no longer exports `openDesktopSecureOwner`, `IDesktopSecureOwnerOptions` and `TDesktopSecureSecret`. The sequence that opens a native owner's secure link now lives in the private local host package, and a desktop calls it with the layout `resolveDesktopSecureLayout` returns, so the subpath keeps only the desktop controller, the parsers, the content security policy helper and that layout. There is no replacement export, because the local host package is private.
- 75ca40a: `@robota-sdk/agent-cli/desktop-host` adds `resolveDesktopSecureLayout` and its `IDesktopSecureLayout` type. Given the product config and the environment, it returns the CLI's layout for opening a secure owner link as plain values: the state root, the keyring path, the supervised runtime directory, the workspace-root broker's approvals file and launch recipe, the start-lock removal hint, and the runtime's argument layout, token names and refusal copy. It reads no key, takes no lock and starts nothing.
- def5b2a: A new `helperProvider` setting in `<user-state>/settings.json` names the provider profile that serves a managed session's side requests (session naming, `auto` permission classification) when the main provider runs its own agent loop. It is never guessed from the main provider or the environment, your organization's `allowedProviders` policy applies, safe mode ignores it, and a name that cannot be built stops the start with a message naming the setting. The sessions served by `--serve`, `acp` and `mcp serve` now also keep a durable execution journal beside your session records, so a managed turn that was interrupted is found at the next start and refuses further input instead of repeating work; it is removed with its session, is never written where conversations are sealed or with `--no-session-persistence`, and an ordinary model provider never writes to it.
- 660980f: On macOS, the terminal and the background runtime now refuse every debugger attach while secure conversations are on, so another program of your account can no longer read the open keys from their memory with `lldb -p`. To debug one of those processes, start it with `ROBOTA_ALLOW_DEBUGGER_ATTACH=1`: it can then be attached to, and for that reason it refuses to open the keys, saying so and naming the variable (unlock again by starting it without the variable). Print mode, `acp`, `mcp serve` over stdio and commands are unchanged, and so are plain (non-secure) conversations.
- 6dba2e3: The terminal UI now starts while secure conversations are on; before, it exited with `Secure conversation sealing key holder is unavailable; no conversation store may open.` before showing a prompt, and the `/unlock` and `/lock` commands the documents describe could not run in any process. It starts on a locked key holder, like print mode, `acp` and `mcp serve`, so what it writes is sealed to the keyring and it asks for no passphrase to start. `/unlock` (yours alone, never the agent's) asks for the passphrase at the secret terminal and opens the keys in that terminal's own process, so earlier sealed sessions and prompt history read there; `/lock` drops them again, and so does an idle lock after 15 minutes without a key typed at the terminal (output, timers and the agent never count), which the terminal announces. The terminal opens no WebSocket listener in secure mode, which the secure table refuses and which would otherwise have stopped it from starting; plain mode keeps its listener. An `open` link starts the terminal the same way, and the direct `user-local` command is no longer mistaken for print mode when it is combined with `-p`. A missing or unreadable keyring file still refuses every conversation store, and nothing falls back to plaintext. `secure lock` still reaches live runtimes only; a terminal's keys close with `/lock`, the idle lock or its exit.

### Patch Changes

- 4ec3bc7: `doctor` and `/doctor` now check the user storage where the stores of the current mode keep conversations: in secure mode the sealed `secure-v1/sessions` directory, no longer a plain `sessions` directory. Before, a secure state root reported `not initialized (created on first write)` for the plain directory, and `doctor --repair storage.user` created an empty owner-only `sessions` directory beside the sealed layout. The check reads only the directory's own existence and mode bits, never its entries, builds no store and needs no key holder; the repair now creates or tightens the sealed directory and never a plain one in a secure root. Plain mode prints exactly what it printed.
- 089164c: A hosted organization model can no longer be configured with a zero price per token, so budget enforcement never treats an unpriced provider call as free.
- cddd74a: `init` now says, before it prints or writes anything, that project initialization is not available on a platform that cannot prove a project write stays under the trusted root (every platform but Linux today): ``Project initialization is not available on this platform, because it cannot prove that a project write stays inside the trusted folder; run `<cli> init` on Linux, or create AGENTS.md and <project-state>/settings.json yourself and set up a provider with `<cli> --configure`.`` and it exits 1. Before, on macOS it printed its header and ended with `The live workspace broker refused the operation (write-outcome-unknown).`, which hid that the limit is the platform's and that retrying cannot cure it. The question is put to the framework (`supportsWorkspaceProjectMutation`), the same answer its project writer gives, so the two cannot disagree. A host that supplies its own project mutation capability keeps it, a refusal on a platform that can write is still reported as the host gave it, and `init` on Linux behaves exactly as before.
- 4c7547e: `--attach`, `session attach` and the attach from `session view` now bring the terminal up on a secure runtime after the owner unlocks; before, the terminal exited with `Secure conversation sealing key holder is unavailable; no conversation store may open.` because it asked for the sealed prompt history file, which no secure process may open without a key holder. The attached terminal registers no key holder and builds no history store in secure mode, so it offers no `Ctrl+R` prompt-history search there; the runtime's own session keeps writing its history, sealed. Attaching in plain mode is unchanged.
- c0b52b1: `--help`, `-h`, `--version`, `usage --help`, `session list`, `session release`, `doctor`, `eval`, `mcp add|login|logout`, `user-local`, `--check-update`, `--reset` and a mistyped option now work while secure conversations are on; before, each exited with `Secure conversation sealing key holder is unavailable; no conversation store may open.` (and the doctor failed its workspace check with it), because the router composed a session store before it knew which command it was running, and none of them is a conversation surface or has a key holder. They compose the workspace without a session store, so no store is built for them and none of them is given a key holder. `session list` lists live processes and supervised sessions, which come from registrations, and says the saved sessions are sealed and not listed here; run `/unlock` in the terminal, then `/resume`; its JSON listing keeps `saved` empty and adds `"savedSealed": true`, so sealed reads differently from none. Nothing falls back to plaintext. Plain mode prints exactly what it printed.
- 8827ecc: The terminal's unlock now checks for an open debugger inspector a second time, after the passphrase is typed and before the keyring is tried with it, not only before the prompt opens. An inspector that opened while the passphrase was being typed drops the typed line unused and keeps the keys locked, with the same message as the first check. In a binary built with Bun, a launch that sets `BUN_INSPECT` is now read as an open inspector as well: Bun listens for a debugger there while its `inspector.url()` reports none, so `/unlock` used to ask for the passphrase in a process a debugger could read.
- 2089d9b: `init`, `--configure` and `--configure-provider` now work while secure conversations are on; before, each exited with `Secure conversation sealing key holder is unavailable; no conversation store may open.`, because the startup built conversation stores before it reached them and none of the three reads a conversation. In secure mode they run on the workspace's settings and project sources alone, with no key holder and no store, and never ask for a passphrase; a saved profile followed by a print run or a prompt is a session invocation and keeps needing its own key holder. `usage`, `usage export` and `session analyze` report only on saved conversations, which are sealed in secure mode and which no command holds a key for, so they now say so (`` `<cli> usage` reads saved conversations, which are sealed in secure mode; open them in the terminal after /unlock. ``) and exit 1 before any store is built, instead of printing the key holder refusal. Plain mode prints exactly what it printed.
- d212bcf: Print mode (`-p`, `--goal`), `acp` and `mcp serve` over stdio now start while secure conversations are on; before, each exited with `Secure conversation sealing key holder is unavailable; no conversation store may open.` before doing anything, because no process but a supervised runtime was given a key holder. They are given a locked one: it holds only the keyring's sealing public key, so what they write is sealed to the keyring and opens only for its owner, and they never ask for a passphrase or unlock. A saved session sealed to the keyring is therefore never opened there: `--continue` says it is sealed and locked and starts a new session, and `--resume` of one is refused. If the keyring file cannot be read these processes still refuse to open any conversation store; nothing falls back to plaintext. The terminal UI, commands such as `usage` and `session list`, `--attach` and plain mode are unchanged.
- 637e15f: `daemon start` and `session start --background` no longer fail while another runtime of the same workspace is running. A runtime's launch reused the workspace's empty saved session even when another live runtime held it, and was refused with `Session session_<id> is open in another process (…); close it there first. If that process is no longer running, release the session with: … --force`: a session the person never opened, with advice that is wrong for a live runtime. The launch now skips an empty session another process holds and starts a fresh one, so a daemon and any number of background sessions run side by side, each on a saved session of its own. An empty session left by a runtime that exited is reused as before, and `-r <id>` and `-c` of a session another process holds are refused as before.
- d40a8db: `session stop`, `session rename`, `session link-pr`, `session unlink-pr` and `session events list|revoke` now say `No supervised session <id> exists.` when the id is well-formed but has no registration (it never ran here, or its runtime has already stopped). Before, they printed the raw `ENOENT: no such file or directory, lstat '…/supervised/<id>'` error, which named a path under the user's state directory. The refusals for an id that is not well-formed, for a registration that changed since it was listed, and for one whose process is not proven alive read exactly as before.

## 4.0.0
### Major Changes

- 2ffabf8: Update the optional hosted SDK peer to `e2b@2.64.0`. Stock hosted execution on Node.js now requires Node 22.19.0 or later; local CLI use keeps the existing Node requirement.

### Patch Changes

- e4f73c8: Update HTTP and MCP dependencies to versions containing security fixes. The transport package now requires Hono `^4.13.16`, MCP Node `^2.1.2`, and MCP Server `^2.4.0` when those optional peers are used.

## 3.4.4
### Patch Changes

- 04a2401: Every run of the CLI now sends a short core harness prompt. It tells the model how the harness renders output and marks `<system-reminder>` blocks, to issue independent tool calls together, to report only what it verified (numbers in a final answer must come from tool results, otherwise "not run"), and to state a denied tool instead of routing around it. A preset's own system prompt follows the core, and `--system-prompt` still replaces the whole prompt. Interactive, print and serve runs all carry it, and `/context prompt` lists it as the `preset-system-prompt` section.
- 069358a: The core harness prompt is now a section of its own (`core-harness` in `/context prompt`) instead of the first part of the preset's system prompt, so a live `/preset` switch to a preset that carries its own system prompt no longer drops it for the rest of the session. The CLI also ships the SDK that asks the Anthropic API to cache the prompt of an agent loop and records what was read from the cache: a session with several model calls now reads most of its prompt from the cache instead of paying full price for it on every call.

## 3.4.3
### Patch Changes

- da5704b: Deleting a project session now removes everything it left: its log, payloads, edit checkpoints and subagent logs, then its record, leaving only the claims guard file. A checkpoint writer still using the session stops the delete with its checkpoints and record kept, deleting again finishes a delete that stopped part-way, and a workspace-root broker started by an older CLI is reported as one to restart. The turn directories a crashed checkpoint writer left are reclaimed at the session's next turn. The CLI also ships this release's SDK fixes: restoring checkpoints of files whose names start with `..`, task events saved without growing every save, and a question before switching away from a session with background work.

## 3.4.2
### Patch Changes

- 18df2ea: The workspace-root broker now removes its `/tmp/robota-root-*` directory when it ends because its user-state root is gone, and a start that launches a new broker removes the directories of brokers that are gone. Every user-state root used to leave a directory holding a socket and a guard file behind, so they accumulated without bound.
- The CLI now ships the SDK fixes released since the last pin adoption: a key typed while the terminal UI starts is kept instead of lost (typing `/exit` as soon as the prompt appeared dropped the `/` in about one start in ten), the off-Linux project-write refusal says why it refuses and what to do, the kill-process error reads as a plain sentence, and JSON mode is sent to the models that declare it.

## 3.4.1
### Patch Changes

- a620642: The telemetry setting errors (such as the one asking for `ROBOTA_TELEMETRY_LOGS=otlp`) and the invalid effort value error now name the environment variables the running product accepts instead of the canonical `PRODUCT_*` names, which an installed product ignores.

## 3.4.0
### Minor Changes

- `/context prompt` lists the sections the session's system prompt was composed from (id, source, size, and the harness version), and `/context prompt <section-id>` prints one section exactly as the model receives it. The sections printed in order are the prompt, byte for byte. The session record keeps that composition beside the prompt, and a fork inherits it. The CLI now runs on the SDK versions that provide this (`agent-framework` 3.3.2, `agent-session` 3.2.8, `agent-product` 3.3.3, `agent-interface` 3.3.2) and on the current patch versions of its other SDK packages.

## 3.3.2
### Patch Changes

- 4a7ec1c: `--help` and the errors for a missing or reused HTTP or observer token now name the environment variables the running product accepts (such as `ROBOTA_HTTP_TOKEN`) instead of the canonical `PRODUCT_*` names, which an installed product ignores.
- 03e7a16: `init` now writes the starter `AGENTS.md`, the project settings and the runtime-data ignore rules in a trusted folder. The stock command refused every time with "requires project mutation permission", because only an embedding host could supply that permission and the CLI never did; a host that supplies its own bounded capability keeps it. On a host that cannot prove a project write stays under the trusted root the write is still refused. `init` also asks before replacing `AGENTS.md` or the project settings when either one already exists, not only when both do; declining, and `--yes`, leave both files as they are.
- 5ea1361: `--serve --open` in an untrusted folder at a terminal now asks the trust question once. A person who answered "start Restricted" (or whose trust grant could not be recorded) was asked the same question a second time, because the startup check ran twice in a row.

## 3.3.1
### Patch Changes

- Refresh the package README so the npm page shows the current package layout, install steps and environment variable names.

## 3.3.0
### Minor Changes

- 57a832a: Watch a served session without being able to change it. `robota --serve --observer-port <port>` with `PRODUCT_OBSERVER_TOKEN` (at least 32 characters, different from the driver and HTTP tokens) opens a read-only loopback listener with its own token: an observer reads the conversation and state, cannot submit, answer prompts, run commands or switch sessions, and its disconnect does not end the session. A secure runtime and a hosted task worker refuse the flag.

### Patch Changes

- Adopt SDK core 3.3, framework 3.3 and session 3.2.6 and workflows 0.0.7. Edit checkpoints are serialized per session and claimed atomically across processes, project logs and history reached through links are refused, and a session that closes normally keeps its record claim until it is down. The live workspace broker now supplies the checkpoint writer leases and directory claims the SDK requires: a lease is held by the broker for the session, ends when its client process is gone, and is released when its trust is revoked.

## 3.2.2
### Patch Changes

- e10f377: Build on the merged SDK packages. The CLI and the desktop app now import providers, host primitives, transport carriers, the default tool set, product assembly and the shared contracts from the subpaths of `@robota-sdk/agent-provider`, `@robota-sdk/agent-os`, `@robota-sdk/agent-transport`, `@robota-sdk/agent-tools`, `@robota-sdk/agent-product` and `@robota-sdk/agent-interface`, instead of the separate packages those replace. The command line, the settings and the behavior are unchanged.
- 5747738: Use the released SDK session roles. A connected client can ask the CLI or the desktop app for its effective role, and a desktop renderer that asks on the hosted desktop path stays connected.
- fa36533: Use the SDK patch release whose shipped types and messages no longer point at internal tracker IDs, so an agent reading the installed types or an error message is not sent looking for tickets it cannot open.
- 56fbaf9: A launch of a secure runtime that fails after the runtime was proved (certification refused, the daemon role not accepted, a deadline missed) now returns only once that runtime is gone. The runtime ends itself when its spawner leaves without certifying it, which closes its control before it answers the launch's stop request; the launch took that for "already gone" and returned while the runtime was still registered, so a caller that went on at once saw a live session with no control.
- efb0831: The workspace root broker now exits once the user-state directory it serves is removed or replaced. Before, it ran until the next reboot, so every run with a temporary state directory, such as a test or a disposable smoke, left one more broker process behind. CLI and desktop restarts still reattach to held approvals while that directory remains.

## 3.2.1

## 3.2.0
### Minor Changes

- 0ea29ac: Add an opt-in secure conversation path for the desktop shell. A native owner credential opens a certified runtime, and the renderer receives a session-only port without a daemon URL or owner capability. Secure drafts remain in memory, and the desktop relocks on reload or exit. The CLI exposes the persisted mode transition and an explicit supervised child command for this host.
- 12ab3f5: Follow a running fork without stopping its parent, steer its job, and continue its record after it ends.
- 9da9c6c: Rename `daemon unlock` to `daemon clear-start-lock` so clearing an abandoned start lock is distinct from unlocking secure runtime keys.

  Allow the session view to hand secure attach to its host for credential-based confirmation.

  Allow hosts to constrain the environment used for workspace identity Git probes.
- ad5e9fb: Allow a verified owner driving an attached terminal to review an unverified stored session. Bind each decision to the attached surface and the exact claimed bytes, and discard it when the owner cancels or the link or keys are lost.

### Patch Changes

- ffaf7d5: Add the runtime half of owner-link admission. Secure mode remains dormant until the product enables it.

  The transport provides the spawner-pair exchange and bounded delivery of queued link frames. The CLI
  uses the exchanged runtime identity to admit owner links, receives read grants without a passphrase,
  locks keys when access ends, and refuses unsecured listener and control paths. The child-session spawn
  paths can be held while a handed-over descriptor is consumed, and the runtime uses that hold during the
  exchange.
- 2a28af7: Read keyrings and recover abandoned lock markers safely on Windows using consistent handle identities.

## 3.1.2
### Patch Changes

- 871fbef: Publish repaired restricted-workspace consumers for the Dev Container Feature and agent image.

## 3.1.1
### Patch Changes

- 7e55f21: Use Darwin's 64-bit inode `fstatfs` and `readdir` entry points on Intel so supported local APFS roots pass stable-root checks and directory listing. Accept the broker's exact substituted-root refusal in native CLI verification.

## 3.1.0
### Minor Changes

- d46727b: The local unlock gate for secure conversations (issue #3679), dormant until secure mode can be turned
  on: no product process is given a key holder yet, so nothing below runs and nothing reads differently.

  - `@robota-sdk/agent-ui-terminal` exports the key custody port types (`IKeyCustodyPort`,
    `TUserReadRequest`, `TReadPurpose`, `TReadability`) and `isUserReadRequest`, which answers whether
    the UI's own mint made a request: an object of the same shape made by a cast is not one.
    `ITuiCliAdapter` gains an optional `keyCustody`. Attaching to a fork sealed while the keys are
    locked asks the port to unlock for it, only when the attach would be honoured. While the terminal
    is handed over to another program, the composer's stdin proxy now forwards nothing.
  - `@robota-sdk/agent-command` adds `/unlock` and `/lock` (`createKeyCustodyCommandModule`,
    `IKeyCustodyCommandPort`), user-only, registered by `createDefaultCommandModules` only when given a
    `keyCustodyPort`.
  - `@robota-sdk/agent-framework`: `lockedSessionMessage` and `lockedSessionsNotice` take an optional
    `unlockCommand` and name it for locked keys, and `editCheckpointsLockedMessage` words a locked
    rewind the same way; without one the wording is unchanged. The TUI passes `/unlock` where it has
    the key custody, in the resume picker, Ctrl+R and fork attach; `/rewind`, `/validate-session`,
    `/agent read` and `/background read` name it where the session registered it.
  - `@robota-sdk/agent-cli` composes the gate for the TUI in secure mode: the passphrase is asked on the
    secret terminal inside the terminal handoff, one question at a time, never where nobody can answer.

  What to do: nothing.
- bc8de21: Resuming a session whose record is there but unreadable — corrupt, written by a newer build, or
  sealed and locked — is refused instead of starting an empty session under that id, which the next
  save would have written over the record. `robota -r <id>` (terminal UI and print mode alike) prints
  `Cannot resume session <id>: …` and exits 1 before anything starts; `-r <name>` that matches no
  readable session says how many sealed sessions are locked instead of "not found".
  `InteractiveSession` throws the same refusal when given such a `resumeSessionId`, and
  `resumeRefusal` is exported for hosts that check first.

  What to do: repair, move or delete the record named in the message, or start a new session without
  `-r`.
- bc8de21: Every CLI process that builds a conversation store (session records, prompt history, tool-result
  spill, edit checkpoints) now records that it is running: an owner-only directory under `presence/` in
  its state root holding its pid, start time and how it was started, removed when it ends, including on
  a hangup, interrupt or termination. A subagent worker does the same when it binds the grant its
  parent sends. The next start removes one a killed process left once its pid has ended. A command that
  builds no store creates none, and a presence that cannot be created is reported once on stderr while
  the session goes on. A tool that lists the state root may see `presence/` while a process runs.

  `secure migrate [--dry-run]` and `secure compact` are reserved for secure mode, which cannot be turned
  on yet: until it can, both refuse with a fixed message and write nothing, and neither is listed in the
  usage. Neither is a slash command, a skill or anything a transport can reach.

  `@robota-sdk/agent-session` adds `compactPromptHistoryFile(path, { sealer })`, which rewrites the
  prompt history with every entry sealed, one per line, replaces the file by rename and catches up what
  terminals appended meanwhile, and `inspectPromptHistoryFile(path, { sealer })`.
  `@robota-sdk/agent-core/node` adds `inspectProcessScopedDirectories(parent, prefix)`,
  `ownerOnThisMachine(owner, current)` and `stageOwnerOnlyFile(path, content)`, and
  `createProcessScopedDirectory` takes `readStartTime` and `durable`.

  What to do: nothing.
- bc8de21: `secure migrate`, still reserved for secure mode (which cannot be turned on yet), now converts every
  conversation store after the prompt history: the user's session records, the subagent transcripts,
  and the state of each trusted project on a host that can write project state (session records, replay
  logs with their payload files, edit checkpoints, and pending memory candidates, which are deleted). It
  then deletes what earlier runs left behind: temp files of crashed writes, sessions kept aside during a
  hand-off, `/editor` buffers in the shared temporary directory and the scratch directories of
  processes that are gone. What it cannot seal safely (a link or a file with another hard link,
  untrusted and non-Linux projects, the SDK's spill directories, anything that does not open with the
  keyring) is listed and left as it is. `--dry-run` shows exactly what a run would do and changes
  nothing. A run that leaves plaintext which a rerun or moving a file aside would remove ends
  incomplete (exit 5) and says what to do; plaintext it can never seal (a project record or log past
  the project read limit once sealed, checkpoint turns kept plain) is listed, and the run still ends
  done. A run stopped part-way finishes when started again. `/rewind` names `<cli> secure migrate`
  for a checkpoint whose sealed copy is still waiting.

  `@robota-sdk/agent-session` adds `migrateNodeSessionStore`, `readSessionStoreWorkingDirectories`,
  `migrateSessionLogDirectory`, `readPromptHistoryProjects` and the format helpers they share.
  `@robota-sdk/agent-framework` adds `migrateWorkspaceProjectSessionRecords`,
  `migrateWorkspaceProjectSessionLogs`, `migrateWorkspaceEditCheckpoints` and
  `migrateSubagentTranscripts`; `EditCheckpointUnreadableError` gains `unfinishedMigration`; and
  `createNodeWorkspaceTrustStore(path, { tightenOnRead: false })` reads a trust store without narrowing
  its mode. Nothing calls the converters outside a migration.

  What to do: nothing.
- bc8de21: `secure` is now a reserved first word on the command line: `robota secure setup | status | verify |
  change-passphrase` manages the keyring for secure conversations, with secrets typed at the terminal
  only. A first argument that is exactly `secure` therefore runs that command instead of starting a
  session with the words as its prompt.

  What to do: to start a session whose prompt begins with "secure", pass the prompt as one quoted
  argument (`robota "secure the config"`) or after `--`.
- bc8de21: `TSessionLoadOutcome` gains a fifth status, `locked`: the record is there and sealed, and this
  process cannot open it right now (`reason: 'no-keys'` when the store keeps its records `'plain'`,
  `'changed'` when a held session's file changed since). `list()` leaves locked sessions out, since
  there is no record to describe; the optional `scan()` returns the listing together with how many it
  left out — `locked`, which an unlock would list, and an optional `noKeys` for those sealed with keys
  this process does not have — and `scanSessionStore`/`listResumableSessions` in
  `@robota-sdk/agent-framework` read it. `lockedSessionReason`, `lockedSessionMessage(id, reason)` and
  `lockedSessionsNotice(locked, noKeys)` word a sealed session by why it does not open, so only locked
  keys are ever met with "unlock"; resume, rename, hand-off, usage and the CLI's notices follow them. A
  served session listing carries how many sealed sessions the host cannot open, its keys locked or
  none that open them, as `lockedSessionCount`; the reason does not cross the wire, so the terminal
  picker and the web session list say how many are sealed and not listed, never to unlock.

  `@robota-sdk/agent-interface-analytics` adds an optional `IPersonalUsageCoverage.lockedSessions`, the
  number of sealed sessions a usage report could not open (locked keys, or none that open them).
  `@robota-sdk/agent-session-analytics` adds an optional `IPersonalUsageSnapshot.lockedSessionCount`,
  which fills it, and the formatted report then reads `locked N` in its coverage line.

  What to do: a `switch` over `outcome.status` handles `locked`; when you write, treat it like
  `corrupt` (do not save over it). A surface that lists sessions can show `scan().locked` and
  `scan().noKeys` so sealed sessions do not look deleted.
- 82663df: One session has one writer across processes. Every claim of a session id now holds the id's writer
  marker in a `claims/` directory beside the records, so a second opener of a session another process
  has open is refused with `has_writer`, naming that process — `-r`, `-c`, the resume picker, ACP
  `session/load`, the served and desktop pool, a served switch, rename and delete. This is a break: a
  session that two processes could open at once before is now refused in the second one.

  `@robota-sdk/agent-core` adds exclusive process markers: the neutral `IProcessMarkers` port with its
  result types, and `createProcessMarkers` on `./node`. A marker is published by hard-linking a flushed
  temp file, moved or removed only under its break lock, and re-verified by its handle before each
  write. The owner record and its liveness rule are now one exported classifier,
  `classifyProcessOwner`, shared with process-scoped directories.

  `@robota-sdk/agent-interface-session` and `@robota-sdk/agent-session`: `StoredSessionRecords` takes
  the marker port, and a store without one does not exist. `claim(id, { lease })` takes over a lent
  marker and `claim(id, { copy: true })` reads a record to copy it without one. `lend(id)` is new: it
  lends a record to another process for as long as that process runs and returns `{ nonce, end() }`.
  Every write of an id holds its marker, and a save whose marker another process broke is refused as
  `released`, never written. `hasWriter` now sees other store instances and processes. Removed, since
  `lend` replaces them: `ISessionAuthorship.exportEnded`, the store's export bookkeeping
  (`hasUnclaimedWriter`), the `exported` claim refusal and the `exported` adopt result.
  `TSessionClaimRefusal` is `has_writer | released`, `TSessionAdoptResult` has `has_writer` in place of
  `exported`, and `has_writer` is a session change and delete refusal code. A store may name its release
  command for a refusal (`releaseCommand`). A refusal of a record lent to a subagent names the
  subagent's process once it took the marker over, and says a subagent this process started holds it
  before (`holder.lent`); `SessionClaimedError.closing` is true only for a session of this process that
  has not let its claim go, which is the one refusal a caller may wait out (`still_closing`).

  `@robota-sdk/agent-subagent-runner`: the parent lends a fork job's record before it spawns the child,
  in either mode; the lease nonce rides on the start payload (`resumeLease`); the child claims its
  record under the lease, saves under that claim and releases it on every exit; the parent ends the
  lease once the child has exited and disconnected, then countersigns under its own marker. A running
  child-process fork therefore has one writer, and attaching to it is refused until the job ends.

  `@robota-sdk/agent-cli` adds `session release <id> [--force]`, the user's own command for a marker a
  crashed or planted process left: on its own it removes only a marker whose process has ended, and
  `--force` removes one whose process may still run only at a terminal and after a y/N. `secure migrate`
  leaves a session open in another process as it is and names it.

  A terminal start whose resumed session another process holds now ends with the store's refusal, as print
  mode does, instead of Ink's error screen; `@robota-sdk/agent-framework` exports `claimRefusalMessage`
  for it, and `claimChangeRefusal` / `claimDeleteRefusal`, which turn a store's claim refusal into the
  client's: `still_closing` for a switch or rename (and `running` for a delete) when a session of this
  process is still closing, `has_writer` in the store's words otherwise. Served rename and delete now
  let the store's write refuse in those words. `@robota-sdk/agent-ui-terminal`: picking a session another process or a subagent holds in the
  resume picker leaves the person on their session, with the store's words as a notice, instead of
  stopping it and blocking the UI on a retry of the same refusal.
- bc8de21: Subagent transcripts and fork jobs work with sealed conversation stores.

  What breaks, and what to do:

  - `createChildProcessSubagentRunnerFactory` and `ChildProcessSubagentRunner` require `logSealing`:
    how the children keep their logs, `{ sealer }` or `'plain'`. A host that seals passes its sealer
    and implements `bindWriteGrant(grant)` in its worker composition; any other host passes `'plain'`.
  - `createSubagentLogger(parentSessionId, agentId, baseLogsDir, { sealing }, fs?)` requires `sealing`
    as its fourth argument, ahead of the optional file system; pass `'plain'` for a plain log.
  - `TSubagentWorkerParentMessage` gains `{ type: 'sealing_key'; grant }`, which
    `isSubagentWorkerParentMessage` accepts: a worker of your own handles it by binding the new grant,
    or stops when it cannot seal to it.

  What is new:

  - A fork job's log is now read from the file the child writes. The child names its log after the
    session it runs (the forked record, else the task) and the parent read `<taskId>.jsonl`, so
    `/agent read` on a fork job showed "No log lines", and with worktree isolation (the default for
    `/fork`) the read was not offered at all. `resolveSubagentLogSessionId`,
    `resolveSubagentTranscriptPath` and `readSubagentTranscriptPage(path, { sealing })`
    (`@robota-sdk/agent-framework`) are the one rule both sides use.
  - In a sealed log a page's offset counts stored records, so it names the same record whether or not
    the keys are locked. `IBackgroundTaskLogPage` gains an optional `unreadable` count of records the
    page could not show (`locked`, `noKeys`, `doesNotOpen`); a run of locked records shows as one fixed
    line, and `/agent read` and `/background read` say whether an unlock would read them.
  - `IInteractiveSessionStore.save` takes optional `{ handoff }`, and the store port gains optional
    `exportHeld(id, { keep })` and `importHeld(id, token)`, implemented by `NodeSessionStore` and
    `WorkspaceProjectSessionStore`: a record written for a fork job is kept apart from the sessions a
    sealing store runs and handed to the job once. A fork job restores from a read made the way a
    writer reads, so an in-process fork job restores the fork `/fork` just wrote while the keys are
    locked. A sealed record a write-only store cannot open loads as
    `{ status: 'locked', reason: 'no-keys' }`.
  - `@robota-sdk/agent-subagent-runner`: with a sealer, the start payload carries the write grant (no
    secret) the sealer issues when the payload is sent and, for a fork job, the parent's held record as
    `resumeHeld` (at most 32 MiB; the job is refused before anything is made for it when none can be
    handed over, naming "unlock" only when locked keys are why). A child already sent its payload gets
    a newer grant as a `sealing_key` message, and one that cannot follow it stops. `bindWriteGrant`
    must return a sealer whose `writeGrant()` equals the grant, or the job fails. `ISubagentRunner`
    gains optional `preflight(job)`, which refuses what `start` would and changes nothing; the worktree
    runner calls it before it prepares a worktree. A job whose start payload cannot be built or sent
    after its child was spawned now cancels the child before it rejects.
  - Job handles may say `transcriptSealed`, and the manager projects it into the task state beside
    `transcriptPath` (`IBackgroundTaskState`, `ISubagentJobState`), where the session record codec
    accepts it. A job-group result gets `transcriptSealed` too. SubagentStart/Stop hooks get
    `transcript_sealed: true` beside the transcript path, and `summarizeBackgroundJobGroup` points at
    `/agent read <taskId>` instead of the path, also for a group restored in a later session.
- 5b46d43: Add model-native web search to the OpenAI provider (hosted `web_search` on OpenAI's own Responses API) and the Gemini provider (Google Search grounding), enabled with the profile option `nativeWebTools.webSearch`. The CLI's default applies to OpenAI and leaves OpenAI-compatible endpoints alone. Gemini searches only when its profile asks, because Google's terms attach conditions to showing and storing grounded results that a terminal cannot meet.

  Breaking: `IProviderDefinition.nativeWebTools` is now a function of the profile being built and the environment the host passes, since the answer can depend on where a profile connects. The OpenAI definition no longer reads `builtInWebTools`, and it reads `nativeWebTools` strictly. New in `agent-core`: `readNativeWebSearchOption`, and `PROVIDER_CONTINUATION_METADATA_KEY`, opaque text a provider needs back on a later request, which the committed assistant message keeps. Gemini uses it to return signed function calls and server-side tool steps.
- a2d36ea: Move what touches a host out of the main entries of `@robota-sdk/agent-command` and `@robota-sdk/agent-preset` into new Node-only `./node` subpaths (`"browser": null`), so neither main entry names a Node module of its own. Both stay Node-only until the packages they import go neutral.

  - `@robota-sdk/agent-command/node` (new) holds `/shell` and `/editor` (`createShellCommandModule`, `createEditorCommandModule` and their sources, entries, `execute*`, `resolveShell`, `resolveEditor` and `spawnInherited`), `createTerminalClientCommands` (an attached terminal runs `/shell` and `/editor` itself), `createNodeDoctorDeps` and `resolveCommandOnPath`, and the new `openFileInEditor`. Import these from `/node`.
  - `createDefaultCommandModules` no longer builds `/shell` and `/editor`, and its `editorTemporaryDirectoryPrefix` option is gone: a Node product adds the two modules beside the default set, as `@robota-sdk/pack-coding` already does. The CLI's command list is unchanged.
  - `/doctor` takes its probes and writers by injection. `createDoctorCommandModule(inputs, deps, display)` has no default for `deps` (pass `createNodeDoctorDeps` from `/node`), `IDoctorDeps` gains `ensureOwnerOnlyDirectory` and `writeSettings` for the confirmed repairs and a required `files: IFileSystem` that the plugin and skill probes read installed extensions through, and `createDefaultCommandModules` takes `doctorDeps`. Absent, `/doctor` is still listed and answers that it is unavailable on this host; nothing is probed or written.
  - `/git` runs through an injected process. `createGitCommandModule({ port })` has no default `createGitProcess()` any more and `createDefaultCommandModules` takes `gitProcess`; absent, `/git` is still listed and answers that it is unavailable on this host, and no process starts. `@robota-sdk/agent-command` no longer re-exports `createGitProcess`, `gitEnvironment`, `ICreateGitProcessOptions`, `IGitProcessPort`, `IGitProcessRunOptions`, `TGitProcessFailureReason` or `TGitProcessOutcome`: import `createGitProcess`, `gitEnvironment` and `ICreateGitProcessOptions` from `@robota-sdk/agent-framework/node`, and the port and outcome types (`IGitProcessPort`, `IGitProcessRunOptions`, `TGitProcessFailureReason`, `TGitProcessOutcome`) from `@robota-sdk/agent-framework`, which owns them. `@robota-sdk/agent-cli` and `@robota-sdk/pack-coding` pass `createGitProcess()`.
  - `/keybindings` opens its file through an injected `TOpenFileInEditor`: `createKeybindingsCommandModule(file, openInEditor)` and the new `keybindingsEditor` option of `createDefaultCommandModules` (pass `openFileInEditor` from `/node`). Absent, `/keybindings` answers that the editor is unavailable here and creates no file.
  - `/provider` and `/model` read a `$ENV:` credential reference from the host's `env` snapshot only. Absent, the reference reads as unset (the setup says so and asks again); the live process environment is no longer consulted by the command itself.
  - `/loop` takes its ids and per-loop offset from `randomId` and `sha256Hex` in `@robota-sdk/agent-core`; both read exactly as before.
  - The `/doctor` check ids (`settings.<scope>.<family>`) read a project-relative path a Windows host joined with `\` as they read one joined with `/`.
  - `@robota-sdk/agent-preset/node` (new) holds `loadExternalPresetsFromDir`. The main entry gains `loadExternalPresetsFromFiles` (`IExternalPresetFile` list of `{ fileName, read }`), which has the same per-file error rules over files a host hands it; only `*.json` names are read. Output-style file ids are read from the file name without `node:path`.
  - `@robota-sdk/agent-cli` passes `createNodeDoctorDeps` and `openFileInEditor`, and reads the preset directory and runs the attached terminal's commands through the `/node` entries, so every command behaves as before. `@robota-sdk/pack-coding` and `@robota-sdk/agent-ui-terminal` (tests) import `/shell` and `/editor` from `@robota-sdk/agent-command/node`; `@robota-sdk/agent-ui-web` only has a test comment updated.
- ee7f7ef: Make the main entries of `@robota-sdk/agent-tools`, `@robota-sdk/agent-framework`, `@robota-sdk/agent-command`, `@robota-sdk/agent-preset` and `@robota-sdk/agent-product` platform-neutral. They run unchanged in a browser, a Web Worker, Node, Deno and Bun, and no longer map `"browser": null` on `.`. Every package is now in exactly one of ARCHITECTURE.md's three platform lists; the "Not yet neutral" list is gone.

  - `@robota-sdk/agent-tools` no longer re-exports `GrepIsolationError`, `ReadByteLimitError`, `ReadCancelledError`, `createBashTool`, `createEditTool`, `createGlobTool`, `createGrepTool`, `createReadTool`, `createShellTool`, `createWriteTool` and `webFetchTool` from its main entry. They are on `@robota-sdk/agent-tools/node` only, which is where `@robota-sdk/workflows` 0.0.4 imports them.
  - The five packages build once into `dist` (not `dist/node`) and their `exports` map `import` and `require` only. A Node-only subpath keeps `"browser": null`: `./node` on `agent-tools`, `agent-framework`, `agent-command` and `agent-preset`, and `./testing` on `agent-framework`. Specifiers and the code behind them are unchanged; only a deep import of `dist/node/*` breaks.
  - `/user-local` and `executeUserLocalDirectCommand` read and write their storage root through an injected file system, as `/doctor` does through `doctorDeps`: `createUserLocalCommandModule(storageRoot, fsAsync)`, the `userLocalFileSystem` option of `createDefaultCommandModules` and the `fsAsync` option of `executeUserLocalDirectCommand`. They no longer import `NodeFileSystemAsync` themselves, and absent a file system the command is listed and answers that it is unavailable on this host; nothing is read or written.
  - `@robota-sdk/agent-cli` passes `new NodeFileSystemAsync()` from `@robota-sdk/agent-framework/node` for both, so `/user-local` and `agent user-local` behave as before.
- a2d36ea: Session assembly, the runtime and the query read what the host lends instead of reaching for Node. A capability the host leaves out is absent, and `{}` is a valid host.

  - `@robota-sdk/agent-framework`: the home directory, workspace path resolver and path canonicalizer a `Session` receives come from `host.homeDirectory`, `host.createWorkspacePathResolver` and `host.canonicalizePath`; one the host omits is not passed, and the session treats it as agent-session documents. The hook executors come from `host.createHookExecutors` (given the shell a product chose for command hooks): a host that lends none seeds none, and a config that declares a command or HTTP hook is refused at assembly, naming the host member. A subagent given no executor list gets the host's; when the host lends none, `createSubagentSession` refuses a declared hook at construction, as its parent does, instead of letting a hook on an advisory event run nothing. The default tool tier comes from `host.createDefaultTools`: a host that lends none has no default tier, `defaultTools` still replaces it, and the framework's runtime code no longer imports `@robota-sdk/agent-tool-defaults` at all (the dynamic import is gone). `createQuery({ host: {}, ... })` therefore has no built-in tools; pass `createNodeFrameworkHost({ createDefaultTools })` for the tools the CLI has. The background task runners of `createAgentRuntime` default to `host.createBackgroundTaskRunners()`, else none, and a task kind with no runner is refused by the manager. A failed lifecycle observer goes to `host.reportObserverFailure`, else the executor's own `console.warn` line. The auto-mode classifier lists git remotes through `host.readGitRemotes`; a host that lends none trusts no remote. A trusted `projectAccess` on `createQuery` or `createAgentRuntime` needs `host.canonicalizePath`; without it they throw `WorkspaceAuthorityRequiredError`. `createSession` no longer imports `node:crypto`. `BackgroundJobOrchestrator` takes `reportObserverFailure` in its options. `createSubagentLogger`, `migrateSubagentTranscripts`, `readSubagentTranscriptPage`, `resolveSubagentLogDir`, `resolveSubagentLogSessionId`, `resolveSubagentTranscriptPath` and their types move from the main entry to `@robota-sdk/agent-framework/node`.
  - `@robota-sdk/agent-executor`: exports `reportObserverFailureAsConsoleWarning`, the line a manager writes when no reporter is given, for an owner that delivers to observers itself.
  - `@robota-sdk/agent-subagent-runner`, `@robota-sdk/agent-cli`: import the subagent transcript functions from `@robota-sdk/agent-framework/node`.
- 7ce5e73: Add the framework host and make `host` and `cwd` required wherever the framework builds a session. The host is passed and accepted but nothing reads it yet, so behaviour is unchanged.

  - `@robota-sdk/agent-framework`: `IFrameworkHost` lists what a platform lends the framework (home directory, workspace resolver, path canonicalizer, exit flush, environment, files, git, git remotes, hook executors, background task runners, default tools, observer failure report, async scope, project mutation support). Every member is optional and an absent one means the capability is off, so `{}` is a valid host. `IAsyncScope` is the port behind `createAsyncScope`.
  - `@robota-sdk/agent-framework/node` (new, `"browser": null`) exports `createNodeFrameworkHost({ createDefaultTools })`, which fills every member for a Node process. The composition root names `createDefaultTools` from `@robota-sdk/agent-tool-defaults`; pass `() => []` for sessions with no default tier. `@robota-sdk/agent-framework/testing` exports `createTestFrameworkHost(overrides?)`, the same host with the real default tools, where an override replaces a member and an explicit `undefined` removes it.
  - `host` is required on `InteractiveSession` (both construction shapes, so on `buildRuntimeSession` and `startRuntimeHost` too), `createSession`, `createSubagentSession`, `createQuery`, `createAgentRuntime` and `createStatelessRuntime`, and on the options of `createInteractiveRuntime`, `createProgrammaticAgent`, `HeadlessInteractionChannel` and an in-process subagent runner. A missing `host` throws at construction, naming `createNodeFrameworkHost`.
  - `cwd` is required, and absolute as it already had to be, on `createSession`, `createQuery`, `createStatelessRuntime` and an injected-session `InteractiveSession`. The `process.cwd()` fallback is gone: a caller that relied on it passes `process.cwd()` itself.
  - `@robota-sdk/agent-cli`: `startCliCore` takes the host as its second argument and `runPrintMode` as its second after the product runtime; `startCli` and the headless entry build it with `createNodeFrameworkHost`. `IRunEvalDeps.host` is required unless `runFn` is given.
  - `@robota-sdk/agent-subagent-runner`: `ISubagentWorkerComposition.host` is required; the worker builds its child session on it, and the product's composition supplies it.
  - `@robota-sdk/agent-ui-terminal`: `IRenderOptions` and `ITuiInteractionChannelOptions` take `host`.
  - `@robota-sdk/agent-command`, `@robota-sdk/agent-product`: their tests and scenario scripts pass a host; no published surface changes.
- a2d36ea: Make `InteractiveSession`, the git reads, the headless output and the task context read their platform from the host instead of from the process they run in. Where the Node host supplies a capability, behaviour is as before; where a host leaves it out, the code says so.

  - `@robota-sdk/agent-framework`, session: the session reads `host.git`, `host.files`, `host.canonicalizePath`, `host.homeDirectory`, `host.registerExitFlush`, `host.supportsProjectMutation` and `host.createAsyncScope`. Without `git`, `readProjectStatus` and `readProjectDiff` return `failed`; without `files` a project diff is refused (containment cannot be proven), an Edit diff carries no context lines from the file, `pluginDirectories` makes the constructor throw, and a workspace manifest's local entries are refused by name; without `files` or `canonicalizePath` `/cd` refuses, and `/cd ~` refuses without `homeDirectory`; without `supportsProjectMutation` "allow for project" is not offered and checkpoints report `host-cannot-write-project`; without `registerExitFlush` the session log is not flushed at an abnormal exit. Session ids, loop ids and history entry ids use `randomId`.
  - `@robota-sdk/agent-framework`, commands: a host without `createAsyncScope` (a browser) cannot tell overlapping commands apart, so the skill router stays strictly nested. It runs one user or remote command at a time and answers a second with `Another command is already running on this host`; it admits a model command only when no such command runs or that command has started its own turn, and refuses any other the same way; and it refuses a forked skill before it starts, in a message naming `createAsyncScope`, because a fork's resource window needs a scope that follows the fork's own calls. The Node host's `createAsyncScope` keeps every command's scope and every fork's resource window on its own call chain, as before.
  - `@robota-sdk/agent-framework`, git: `createGitProcess`, `gitEnvironment`, `GIT_DEFAULT_TIMEOUT_MS`, `GIT_ENV_DENYLIST`, `GIT_MAX_OUTPUT_BYTES` and `ICreateGitProcessOptions` move from the main entry to `@robota-sdk/agent-framework/node`. `gitFailureMessage`, the port types and the status and diff readers stay on the main entry. `readProjectGitDiff` takes the host's `files` as a required fourth argument.
  - `@robota-sdk/agent-framework`, headless: `createHeadlessRunner`, `createHeadlessTransport` and `HeadlessInteractionChannel` take a required `output` (`IHeadlessOutput`: `stdout` and `stderr`, each anything with `write(text)`), and write nothing to `process`. `readCurrentGitBranchFromNodeHost` takes its file system as a required second argument; a relative `cwd` has no branch.
  - `@robota-sdk/agent-framework`, internal signatures: `buildDiffState` and `applyToolEnd` take the host's `files` instead of defaulting to the Node file system.
  - `@robota-sdk/agent-cli`: print mode passes `{ stdout: process.stdout, stderr: process.stderr }` as the headless `output`, and the open-invocation host takes `createGitProcess` from `@robota-sdk/agent-framework/node`.
  - `@robota-sdk/agent-command`: `createGitProcess`, `gitEnvironment` and `ICreateGitProcessOptions` are no longer re-exported; import them from `@robota-sdk/agent-framework/node`.
- be32d9b: Make the provider, org-policy, plugin and user-local modules of the framework platform-neutral. They no longer reach for the process environment, the process streams or the file system; each takes what it needs from its caller, and an absent one means the capability is off.

  - Provider environment: `$ENV:` references and a definition's default credential variable are read against the `env` the caller passes, which is either a map or a resolver function (`readProviderSettings`, `createProviderFromSettings`, `resolveEnvDefaultProvider`, `resolveActiveProvider`, `validateProviderProfile`, `buildProviderProfile`, `buildProviderSetupPatch`, `checkSettingsDocument`, `buildProviderProfilesSnapshot`, `testProviderProfileCommand`). With none, every reference reads as unset instead of falling back to `process.env`: `resolveEnvDefaultProvider` finds no provider, `readProviderSettings` throws `ProviderConfigError`, and a profile whose credential is an unset reference fails its credential check. `TProviderEnvironment` and `resolveProviderEnvironment` are exported for a host that builds its own. A session reads its `environment` option, then `host.env`. `@robota-sdk/agent-cli` always passes its environment snapshot; a host that passed none to the workflows commands gets the unset behaviour.
  - Org policy and settings check: `loadOrgPolicy` and `checkNodeHostSettingsFile` read files, so they moved to `@robota-sdk/agent-framework/node`. `formatOrgPolicyViolationMessage`, `isApiKeyPlaintext` and `checkSettingsDocument` stay on the main entry.
  - Plugins: `fs` is required, with no `NodeFileSystem` default, on `BundlePluginLoader` (third argument, after `enabledPlugins`, which may be `undefined`), `BundlePluginInstaller`, `MarketplaceClient`, `NodeHostPluginSettingsStore`, `createHostBundlePluginLoader`, `loadHostBundlePluginsFromScopes` and `loadHostBundlePluginInspectionFromScopes`, whose options are now required. Each refuses at construction without it, naming `NodeFileSystem`. A registry record refused as outside the plugin root was written to `process.stderr`; it goes to the new `onWarning` option, or the library logger when there is none. `TExecFn` returns `string | Uint8Array` instead of `string | Buffer`. A session whose `pluginDirectories` are set needs `host.files`, and throws at construction without it.
  - User-local: `fsAsync` is required on the memory and storage functions, and `activeRepositoryRoot` must be absolute (a relative one used to be resolved against the process directory). A storage root inside a repository directory whose name starts with two dots is now refused. The absolute check accepts either platform's spelling (`/x`, `C:\x`, `\\srv\share`) and does not know which one this host is, so a Node root resolves its path first, as `@robota-sdk/agent-cli` now does; a Windows `\x` otherwise takes its drive from the process and is refused as relative, and on POSIX `C:\x` is accepted as the absolute path it spells.
  - `@robota-sdk/agent-framework/node` exports `NodeFileSystem` and `NodeFileSystemAsync`.
  - `@robota-sdk/agent-command`: the provider commands (`IProviderCommandModuleOptions.env`, `providerEnvironment` of the default command modules, the startup `env`) take a map or a resolver, and no longer read `process.env` when there is none; `/provider add` with a `$ENV:` key now checks it against the same environment `buildProviderSetupPatch` does.
  - `@robota-sdk/agent-cli`, `@robota-sdk/agent-command`: pass `NodeFileSystem`, `NodeFileSystemAsync` and a stderr `onWarning` where they compose these modules, so their behaviour is unchanged; the user-local storage root is resolved against the platform before the framework sees it.
- a2d36ea: Make the settings, contribution-root and transport-settings modules of the framework platform-neutral. Settings layers and stores on the main entry no longer open a settings file; they ask the host for text and for a store, and the file-backed halves moved to `@robota-sdk/agent-framework/node`. Plugin enablement still works on the user settings file by the source's `path`, through an `IFileSystem`, so a user source with no `path` enables no plugins.

  - Settings sources: a host source is now `IHostSettingsSource` (replacing `INodeHostSettingsSource`) with `kind`, `scope`, `displayName`, an optional `path` and a required `read()` that returns the document's text, `undefined` when it does not exist, and throws when it exists but cannot be read. `readSettingsSourceText` and every settings layer read through it, so an absent, empty, corrupt or unreadable layer is classified and refused exactly as a file layer is. A host with no file system passes its own sources and stores. `createNodeHostSettingsSource` and `createNodeHostSettingsStore` moved to `/node`; the Node source reads the file the way it always did, and the store still writes owner-only.
  - Settings files: `readSettings`, `writeSettings`, `updateModelInSettings`, `deleteSettings` and `resetUserConfig` (with `IResetUserConfigResult`) moved to `/node`, unchanged. `TSettingsData` is exported from the module that defines `ISettingsDocumentStore`, and `TSettingsScope` from the scope types; both stay on the main entry.
  - `applyStatusLineSettings` and `applyAppearanceSettings` take an `ISettingsDocumentStore` instead of a settings file path, so they read and write through whatever store the host built. `@robota-sdk/agent-cli` passes a `createNodeHostSettingsStore` over the product's user settings file.
  - Contribution roots: `createNodeHostContributionSource` and `createDefaultUserContributionSources` moved to `/node`. `createContributionSourcesForProjectAccess(access, userSources)` takes the user `IContributionSource[]` the caller built, where it took a home directory and built the Node source itself; with none, a session has the trusted project's sources only.
  - Transport settings: `TransportRegistry` takes an `ITransportSettingsRepository` only. A file path string is no longer accepted; pass `createFileTransportSettingsRepository(path)` from `/node`. `createMemoryTransportSettingsRepository` stays on the main entry.
  - `readPackageVersion` moved to `/node`.
  - `@robota-sdk/agent-command`: the doctor names a host settings source that has no `path` by a slug of its `displayName` (`settings.<scope>.<slug>`, `settings.user.unnamed` when the name has no letters or digits), labels the check with that name, reports no path for it and never offers a repair for it. A source with a `path` is unchanged.
  - `@robota-sdk/agent-cli`, `@robota-sdk/agent-ui-terminal`: import the moved symbols from `/node`; behaviour is unchanged.
- a2d36ea: Move the edit checkpoint store and the session stores off the framework's main entry, so a session's checkpoints and stored sessions are typed by contracts a host with no files can implement. The package stays Node-only until the rest of the split lands.

  What a session now takes:

  - `editCheckpointStore` is an `IEditCheckpointStore` (new, on the main entry: `beginTurn`, `captureFile`, `finalizeTurn`, `list`, `countUnreadable`, `listing`, `inspect`, `restoreToCheckpoint`, `rollbackThroughCheckpoint`, the branch methods and the active-branch pointer), not the `EditCheckpointStore` class. A host that keeps checkpoints somewhere other than a project's files implements the interface; absent, a session has no checkpoints and says why, as before. `createEditCheckpointStore` options of the CLI and the terminal UI are typed the same way.
  - `IInteractiveSessionStore`, `IInteractiveSessionRecord`, `IResumableSessionSummary` and `TSessionLoadOutcome` are now exported from the main entry, so a host with no files can implement the store it passes as `sessionStore` without reaching into `@robota-sdk/agent-interface-session`. `IHostToolResultSpillStore`, the listing and resolving helpers (`scanSessionStore`, `listResumableSessions`, `resolveSessionIdByIdOrName`, `lockedSessionsNotice` and the rest) and `decorateSessionStore` stay on it; they work over any store.

  Moved to `@robota-sdk/agent-framework/node` (no longer on the main entry): `EditCheckpointStore`, `createDirectoryEditCheckpointState`, `migrateWorkspaceEditCheckpoints` and the types `IEditCheckpointStateStorage`, `IEditCheckpointMigration`, `IMigrateEditCheckpointsOptions` and `TEditCheckpointKeptPlainReason`; `createProjectSessionStore`, `createNodeHostSessionStore`, `createUserSessionStore`, `createUserPromptHistoryFile`, `createNodeToolResultSpillStore`, `sweepStaleToolResultSpillDirectories`, `WorkspaceProjectSessionStore`, `WorkspaceSessionLogSink`, `WorkspaceSessionLogSource`, `projectSessionClaimsDirectory`, `migrateWorkspaceProjectSessionLogs`, `migrateWorkspaceProjectSessionRecords` and their option and result types. They seal, read and migrate exactly as before, through `@robota-sdk/agent-session/node`. The repository's lint rule that keeps product packages from building a conversation store outside the product factory now names the same constructors on the Node entry too.
- a2d36ea: Make the workspace trust modules of the main entry platform-neutral: they no longer import `node:fs`, `node:path`, `node:crypto`, `node:child_process`, `process`, `Buffer` or `@robota-sdk/agent-file-authority`. The package stays Node-only until the rest of the split lands.

  What is now required:

  - `WorkspaceTrustService` takes `projectFiles` (`IWorkspaceProjectFiles`: `readBytes`, `listDirectory`, `inspectKind`, `createMutationBoundary`, `createStableWriter`), the host's own file operations. A service built without them, or with one of them missing, throws `WorkspaceAuthorityRequiredError` at construction. The service binds them to each authority it mints; nothing else in the framework opens a project path, and the authority brand, its records and the issuer stay unexported, so a look-alike object is refused as before.
  - A host with no file operations builds no service: it passes `createRestrictedWorkspaceProjectAccess('untrusted', cwd)` as `projectAccess`, which carries no authority and so reads and writes nothing, exactly as a Restricted session did.
  - A Node host builds a trusted session with `createNodeWorkspaceTrustService(storePath, directories)` from `@robota-sdk/agent-framework/node`, or composes `new WorkspaceTrustService({ identityResolver, store, projectFiles: createNodeWorkspaceProjectFiles() })`. Reads, listings, kinds and writes are the same root-relative, link-refusing, stable operations as before, and a write is still refused off Linux.

  Moved to `@robota-sdk/agent-framework/node` (no longer on the main entry): `createNodeWorkspaceIdentityResolver`, `createNodeWorkspaceTrustService`, `createNodeWorkspaceTrustStore`, `inspectPreTrustProjectPaths`, `supportsWorkspaceProjectMutation`, and the types `INodeWorkspaceTrustStoreOptions`, `IPreTrustProjectPathInspection` and `TPreTrustProjectPathKind`. New there: `createNodeWorkspaceProjectFiles`. New on the main entry: the types `IWorkspaceProjectFiles`, `IWorkspaceProjectMutationBoundary` and `IWorkspaceProjectStableWriter`.

  `.` and `./node` share one module instance in both the ESM and the CJS output, so an authority the Node service mints is accepted by `assertWorkspaceProjectAuthority`, `getWorkspaceProjectReader`, `getWorkspaceProjectIdentity` and `assertWorkspaceProjectMutationForAuthority` on the main entry, which `@robota-sdk/workflows` 0.0.3 calls.

  The service, the reader, the state storage, the mutation and the settings writer keep what they hold in `#` fields and methods, so no property or method of one of them, reachable at runtime, carries the host's file operations, the generations that decide an authority's liveness or the step that mints one.

  Unchanged on Windows and POSIX: the `relativePath` of a `readTextAlongAncestors` entry and the `projectRelativePath` of a state storage keep the separator of the host's own root.
- b7b6cd0: Make the MCP client platform-neutral.

  - `@robota-sdk/agent-core` exports `sha1Hex` (string or bytes), beside `sha256Hex`, for a digest that names something and must stay equal to the one an earlier run wrote.
  - `@robota-sdk/agent-mcp`: the main entry no longer reaches a Node built-in, a Node global or `@robota-sdk/agent-core/node`, and the package moves to the platform-neutral list. `createStdioAdapter` (with `IMCPAdmittedStdioEndpoint`, `IMCPStdioAdapterOptions`, `IMCPStdioAuthority`, `IMCPStdioExecutable` and `IMCPStdioInput`), `createFileOAuthCredentialStore`, `createFileOAuthRefreshLock` (with `IFileOAuthRefreshLockOptions`) and `startOAuthCallbackServer` moved to the new `@robota-sdk/agent-mcp/node`. `MCPStdioError`, `MCPTransportEgressRefusedError` and `isExecutionEnvironmentName` stay on the main entry, so the session and the supervisor still classify a stdio or egress failure on every platform.
  - `@robota-sdk/agent-mcp`: `IMCPHttpTransportDeps` is `{ egress }`, required, instead of `{ policy?, lookup?, fetch? }`; `createStreamableHttpAdapter(deps)` and `admitHttpEndpoint(endpoint, deps)` no longer default it, `IMCPAdmittedHttpEndpoint.egress` is required, and `constructStreamableHttpTransport(admitted)` takes no second argument. `IMCPHttpEgress` judges a destination and opens the carrier every request of an admitted endpoint is sent through. `createNodeHttpEgress({ policy, lookup, fetch })` on `/node` is the egress of before — resolved-address policy, pinned connection, owner/test `fetch`. A browser host passes `{ egress: createWebFetchEgress() }` (web `fetch`, any `http:` or `https:` URL, nothing resolved or classified). A call without an egress does not compile, and one that omits it anyway is refused at admission with `egress-unavailable` before anything is sent.
  - `@robota-sdk/agent-mcp`: cancelling a tool call over Streamable HTTP still withdraws that call's own request on a legacy connection, as before; it is now done by JSON-RPC id and needs nothing from the host. A call's `traceparent` is its own per-request header, and its cancellation repeats it. A refused redirect is reported as one where a browser's `fetch` hides it as an `opaqueredirect` with status 0; it was retried as a transient failure.
  - `@robota-sdk/agent-mcp`: `IMCPOAuthNetwork` is a port (`get` and `post` returning a bounded response or a refusal) instead of `{ policy, lookup, fetch }`; `createNodeOAuthNetwork` on `/node` is the egress-policy implementation. `runMCPOAuthLogin` takes the loopback listener as an optional `callbackListener` (`IMCPOAuthCallbackListener`; `loopbackOAuthCallbackListener` on `/node`); without one a sign-in that needs it fails with `callback-unavailable`. The sign-in `state` is 32 random bytes in hex (it was base64url).
  - `@robota-sdk/agent-mcp`: a `headersHelper.command` is judged absolute by its own text (`C:\tool.exe` is absolute on any host) instead of by the host's `path`. Activation identity, definition fingerprints, security identities, truncated tool names and skill manifest digests keep the bytes they had.
  - `@robota-sdk/agent-cli` composes the Node pieces itself: its MCP composition, OAuth host and login command build the Node egress, OAuth network, credential files and loopback listener from the same options as before, so HTTP servers keep the pinned connection, the private-address refusal and trace propagation.
- 42d595e: Split `@robota-sdk/agent-tools` into a platform-neutral main entry and a Node-only `@robota-sdk/agent-tools/node`.

  - `@robota-sdk/agent-tools/node` (new, `"browser": null`) holds what touches a host: `createShellTool`, `createBashTool`, `createReadTool`, `ReadByteLimitError`, `ReadCancelledError`, `createWriteTool`, `createEditTool`, `createGlobTool`, `createGrepTool`, `GrepIsolationError`, `webFetchTool`, `createWebFetchTool`, `DEFAULT_OS_SANDBOX_SETTINGS`, `detectOsSandbox`, `OsSandboxClient`, `bubblewrapArguments`, `protectedWorkspaceEntries`, `seatbeltProfile`, their option and status types, and the new `createNodeWorkspaceHostFiles`. `fast-glob`, `@robota-sdk/agent-process` and `@robota-sdk/agent-file-authority` are reached only from it. Import these from `/node`.
  - The main entry keeps `createFunctionTool`, `createZodFunctionTool`, `createAskUserQuestionTool`, `createToolSearchTool`, `matchDeferredTools`, the sandbox ports, `E2BSandboxClient`, `InMemorySandboxClient`, `applyWorkspaceManifest`, retrieval and computer use, and the option types of the built-in tools. Its source reaches no Node built-in or Node global: `AskUserQuestion` ids come from `randomId`, `E2BSandboxClient` decodes a binary file read with `TextDecoder` (a leading byte-order mark is kept, as before), and `PageComputerDriver` encodes screenshots with `btoa`.
  - `applyWorkspaceManifest` no longer reads the host itself. The `hostRoot` option is replaced by `hostFiles` (`IWorkspaceHostFiles`: `resolve`, which turns a `src` into a host path, `readText`, `readDirectory`). Absent, a manifest that names a `localFile` or `localDir` entry is refused before any entry is applied, with an error naming `hostFiles`; a manifest with no local entry still applies. `createNodeWorkspaceHostFiles(root)` from `/node` is the Node implementation, and `agent-framework` passes it with the session's working directory.
  - Temporary: the main entry still re-exports the eleven Node names that the published `@robota-sdk/workflows` 0.0.3 (bundled by `agent-cli`) imports from it, and keeps `"browser": null`. They leave with the next workflows release, and the main entry becomes platform-neutral then.
  - `agent-tool-defaults`, `agent-framework` and `agent-cli` import the Node tools and the OS sandbox from `@robota-sdk/agent-tools/node`.
- 437ca9e: Make the HTTP transport platform-neutral.

  - `@robota-sdk/agent-transport`: `resolveAdmission`, `bearerCredential`, `credentialMatches` and `mintTransportToken` moved from `@robota-sdk/agent-transport/node` to the main entry, and `./node` no longer exports them. Minting uses `randomHex` and comparing uses `constantTimeEqual` from `@robota-sdk/agent-core` instead of `node:crypto`, so every refusal and the idempotence of `resolveAdmission` are unchanged; a credential is now compared as the string it is, where it used to be compared as UTF-8 bytes (a lone surrogate no longer matches another).
  - `@robota-sdk/agent-transport-http`: the main entry reaches no Node built-in or Node global, so its `exports` no longer map `"browser": null`.
  - `@robota-sdk/agent-transport-mcp`, `@robota-sdk/agent-transport-webrtc`, `@robota-sdk/agent-transport-ws`, `@robota-sdk/agent-cli` import the four admission helpers from `@robota-sdk/agent-transport`. `@robota-sdk/agent-interface-transport` only corrects where its comments and README say the admission machinery lives.

### Patch Changes

- 51ad6a4: Children in their own session for secure mode (issue #3679). Nothing turns secure mode on yet, so
  spawning in every product process is unchanged except for the pull-request opener below.

  `@robota-sdk/agent-core/node` adds the child-session policy: `enableOwnChildSessions()` (one-way,
  process-wide, nothing on Windows), `withChildSession(options)`, `execFileInChildSession(...)`,
  `endWithProcess(child)` and `signalChildGroup(child, signal)`, with `resetChildSessionsForTesting()`
  in `@robota-sdk/agent-core/testing`. While the policy is off each returns or runs exactly what the
  caller did before. While on, a child leads its own session and process group, may not inherit a
  terminal descriptor, and its group is killed when the process ends. Command hooks, the identity
  readers, stdio MCP servers, git, the sandbox, background tasks and the CLI's own children use it; the
  terminal handover (`/editor`, `/keybindings`, `/shell`, the workspace-move re-exec) does not.

  Breaking: `removeProcessScopedDirectoriesNow()` is renamed `runProcessEndNow()`, since it now also
  ends the groups of children in their own session. What to do: call `runProcessEndNow()` where a
  crash handler called the old name.

  Plain-mode changes in `@robota-sdk/agent-cli`: the session view opens a pull request with the
  product's own browser opener instead of the `open` package, which is no longer a dependency. macOS
  still runs `open <url>`; Linux runs the `xdg-open` found on `PATH`; Windows runs
  `rundll32 url.dll,FileProtocolHandler <url>` rather than PowerShell's `Start`; and only an https
  link opens. That opener, which sign-in also uses, is now started detached and let go: it settles once
  the opener has started rather than when it exits (it no longer fails after 15 seconds when
  `xdg-open` stays in the foreground), and it is never ended with the process. What to do: nothing.
- b160a57: `daemon start` hands the daemon its transport token over an inherited pipe instead of its environment, so the token no longer appears in the daemon's initial environment, which every program of the same OS user can read. The daemon reads it before starting anything else and refuses to start without it.
- bc8de21: The CLI's hand-off receiver keeps a received session in memory instead of in a file under the state
  root once its session stores seal (secure conversation, not switched on yet). The copy it holds is
  zero-filled once the session is decoded, or as soon as the transfer fails, even after the payload was
  verified; that is best effort, since the decoded text and any copy the runtime makes cannot be wiped.
- 22ad89c: Every listener the CLI opens now opens through one gate that reads its row in a single table of what
  each surface may be in secure mode: the control socket, the WebSocket transport, the served HTTP API
  and browser monitor, MCP over HTTP, external events, the hosted serve relay, local peers, remote
  control, the device mesh and device linking, and the OAuth sign-in callbacks. Nothing changes while
  secure mode is off, which it is everywhere until it can be turned on: every listener binds the same
  address and port and admits the same clients as before.

  What to do: nothing.
- eabce48: A record a store that seals does not verify as the owner's is never resumed, chosen or vouched for
  without the owner's word.

  - Resume: `-c` continues the newest verified session and stops when a newer unverified one exists
    (asking at a terminal, exiting elsewhere). `-r` takes a verified or plain record's exact id, then
    such a record's name, then any other record's id, and refuses a text that is both a verified
    record's name and the id of a record that is unverified or does not read
    (`ambiguousSessionNameMessage`); a store that never seals has no verified record, so there an
    exact id answers before a name and nothing is refused as ambiguous. Breaking:
    `resolveSessionIdByIdOrName` returns a `TSessionIdResolution` (`found`, `ambiguous` with `namedId`
    and `otherId`, `not-found`) instead of an id. An unverified id, or one picked in the picker, is
    shown in fixed text (`unverifiedSessionNotice`, `UNVERIFIED_SESSION_QUESTION`) and asked about —
    before startup only when stdin, stdout and stderr are all a terminal; a yes hands the session the
    digest of exactly the bytes shown. Surfaces with no one to ask refuse
    it, a served switch with the new change-refusal code `unverified`. Listings put unverified records
    after verified ones, the picker marks them first and cuts their names short, and
    `session list --json` adds `authorship`.
  - Forks: a child handed a sealed record runs it only when the parent held it as the owner's, and
    reports each save of it as the new `record_saved` member of
    `TSubagentWorkerChildMessage`, and the parent vouches for the last one once the child is gone, when
    the job started from the owner's own record and no save was refused.
  - Migration: `secure migrate` offers once, at the end of a finished interactive run, to mark the
    sessions it sealed from plaintext (`sealedRecords` on the migration results) as yours. Each store
    is marked on its own; one it could not reach is named, and records the keys locked before marking
    are said to be not marked, to be marked when resumed, apart from changed ones.

  What to do: handle `unverified` and `record_saved` where you switch on `TSessionChangeRefusalCode`
  or `TSubagentWorkerChildMessage`, and read `resolveSessionIdByIdOrName`'s `status`.
- eabce48: Every `InteractiveSession` claims its record and restores only from the claim's read.

  - Breaking: a session store that offers no `claim` is refused when the session is built, and so is
    one given to the in-process subagent runner. `restoreSessionRecordIntoSession` takes the read to
    restore from (a claim's, or a write-only child's of its handed record) and refuses an unverified
    one; it no longer reads the store itself.
  - A record a store that seals calls unverified is refused (`SessionAuthorshipRefusedError`,
    `isSessionAuthorshipRefusedError`: fixed text, nothing the record says) unless the new
    `acceptedDigest` option names exactly its bytes. Those bytes are raised to the owner's only once the
    session has restored from them, and never by `--fork-session`, whose new record is the owner's.
    `checkRestoredRecord` judges the record the session actually restores.
  - Every save of the session's id carries the claim, and every way the session ends releases it —
    `releaseSessionClaim()` for a host that stops waiting on a shutdown. A pool asked for an id
    something here still holds refuses with the new change-refusal code `still_closing`
    (`SESSION_STILL_CLOSING_MESSAGE`, or the store's words for a record a subagent may still save:
    `claimedSessionMessage`).
  - Attach to a fork is no longer offered, and is refused with the reason, while a job in this process
    runs the fork or a child it was handed to may still save it: attaching opens the record as a second
    session, a second writer. Breaking: `ICreateExecutionWorkspaceSnapshotInput.sessionHasWriter` and
    `IResolveExecutionAttachInput.hasWriter` are required, and both read the store's `hasWriter`.
  - When something the session cannot verify changes its record on disk, the session stops saving that
    id and starting work on its own, saves its whole state once under a new id as the owner's, and
    says which. A save only the locked keys refused is tried again at the unlock, and a session that
    ends while either refusal stands, or whose copy could not be written, writes that copy as it ends.

  What to do: give a session store of your own `claim`; handle `still_closing` where you switch on
  `TSessionChangeRefusalCode`.
- ea6fb89: The standalone executables run only the code compiled into them: they no longer read a `bunfig.toml`, `.env`, `tsconfig.json` or `package.json` from the directory they start in, so a cloned repository can no longer preload a script or rewrite the environment before workspace trust is decided. The signed macOS executable no longer carries the `allow-dyld-environment-variables` entitlement, and signing now checks the entitlements on the signed bytes.
- 0a677e9: Offer a web search MCP server (Exa or Parallel, no API key needed) on the first interactive start, and add `mcp add <exa|parallel>` / `mcp add <name> <https-url>` to put an MCP server in the user's settings, approved. The first-start choice connects in that same session.
- 830d3d2: Bind CLI and desktop workspace approval to a live root broker and route project file operations through its retained folder authority.
- 0a677e9: Make model-native web search a provider construction option. Sessions no longer switch it on (`IAIProvider.configureNativeWebTools` is removed); an Anthropic profile enables it with `options.nativeWebTools.webSearch`, and a provider definition declares the hosted web tools it supports in `nativeWebTools`. The CLI turns native web search on by default for every definition that declares it, unless the profile sets `nativeWebTools` itself.
- a8c9e25: `--no-session-persistence` now also covers what a run writes besides its session record: edit checkpoints live in an owner-only, per-process directory that is removed when the run ends (so `/rewind` still works within the run), subagent transcripts are not written, and prompts are not added to the prompt history.

  `EditCheckpointStore` takes an optional `stateStorage` (`IEditCheckpointStateStorage`) for where its manifests and file pre-images are kept, and `createDirectoryEditCheckpointState(directory)` builds one over an owner-only directory. Without it the store keeps writing under the project, as before.
- fab48ad: The CLI keeps spilled tool results and the `/editor` buffer in owner-only, per-process directories of its state root instead of the shared operating-system temporary directory. They are removed when the run ends, including on a hangup, interrupt or termination, and the next start removes those a killed run left behind.

  `NodeToolResultSpillStore` and `createNodeToolResultSpillStore` take a `parentDirectory`: an existing owner-only directory the host owns, used as it is. A store there records its owner, is removed when the process ends without `shutdown()`, and can be cleaned up after a kill with the new `sweepStaleToolResultSpillDirectories(parent)`. The process-scoped directory helpers behind this are exported from `@robota-sdk/agent-core/node`.
- 12cf199: The shipped CLI and headless executables, and the daemon and worker children they re-execute, now keep other programs of the same user from reading them: on Linux each process makes itself undumpable, so its memory and environment cannot be read or traced, and on Node the signal that opens the inspector is held, with re-executed Node children also started with `--disable-sigusr1` where their Node accepts it. A host embedding `startCliEntry` in its own process is unchanged.
- 44e9640: Serialize cooperating session record mutations and marker transitions with a crash-released per-session operation lock. Marker construction now requires a host lock, and hosts must stop older writers before sharing their session directory with the new version. Forced release does not stop a running writer or its children.
- 779781c: The CLI bundles `@robota-sdk/workflows` 0.0.3, which no longer relies on `agent-core`'s process-environment default for `$ENV:` credentials: every provider-backed node passes an explicit resolver. The CLI's behaviour is unchanged: saved and authored instant nodes keep using the CLI's environment snapshot, and `/workflows` does not load the other provider-backed catalog nodes.

## 3.0.7

## 3.0.6
### Patch Changes

- Launch supervised runtimes, including the workspace daemon, with `--disable-sigusr1` where Node supports it, so another program of the same user cannot open their inspector, and redact `authToken` values from persisted session logs and share artifacts.

## 3.0.5
### Patch Changes

- Clarify workflow ownership and the CLI's interactive approval policy.

## 3.0.4
### Patch Changes

- Coordinate verification of published desktop and native release artifacts.

## 3.0.3
### Patch Changes

- Align React dependencies with Ink so supported mixed CLI and web installs share the same React instance.

## 3.0.2
### Patch Changes

- Allow users to approve workflow JSON creation in trusted macOS projects.

## 3.0.1
### Patch Changes

- 95af165: Restore consistent stable package and desktop delivery after the incomplete 3.0.0 publication.
- 5f6b7ad: Consume the published workflow package while preserving host SDK identity.

## 3.0.0
### Major Changes

- 64ba748: **BREAKING — ARCH-042: project filesystem access is now an explicit, host-issued authority instead of an ambient consequence of `cwd`.**

  `@robota-sdk/agent-framework` adds `WorkspaceTrustService` and the opaque
  `IWorkspaceProjectAuthority`, plus bounded reader, settings-writer, state-storage, and mutation
  facets. Public session, settings, context, checkpoint, memory, contribution, query, and replay
  contracts consume those facets. A caller that does not supply `projectAccess` is deliberately
  restricted to user-owned host state and receives no project filesystem capability.

  The framework removes or renames ambient Node/project exports. Migrate `checkSettingsFile` to
  `checkNodeHostSettingsFile`, `readMergedProviderSettingsFromPaths` to
  `readMergedProviderSettingsFromSources`, `resolveProviderSettingsWriteTargetPath` to
  `resolveProviderSettingsWriteTarget`, `FileSystemMemoryStore` / `createFileSystemMemoryStore` to
  `WorkspaceMemoryStore` / `createWorkspaceMemoryStore`, and `PluginSettingsStore` to
  `NodeHostPluginSettingsStore`. Host-only git helpers now carry the `FromNodeHost` suffix.
  `projectPaths`, `resolveSettingsPathForScope`, and `getProviderSettingsPaths` are removed; project
  consumers must use the authority facets rather than recover absolute paths.

  `@robota-sdk/agent-session` renames the Node filesystem implementation `SessionStore` to
  `NodeSessionStore` and adds explicit session-log/external-payload source and sink ports. Session
  replay no longer resolves external payload files from an ambient directory.

  `@robota-sdk/agent-interface-transport` changes `ISkillExecutionPort.loadCommands(cwd, home?)` to
  the authority-bound `loadCommands()` and removes the optional absolute-path leak
  `IInteractiveSessionStore.getFilePath`. `@robota-sdk/agent-command` consequently replaces the
  `cwd` option of `createSkillsCommandModule` with required `contributionSources`; default command
  composition accepts explicit contribution sources and discovers no project skills when none are
  provided.

  `@robota-sdk/agent-cli`, `@robota-sdk/agent-transport`, and
  `@robota-sdk/agent-transport-tui` thread the trusted-or-restricted project decision through every
  session surface. Embedded callers that need project settings, state, context, skills, checkpoints,
  or mutation must mint access through `WorkspaceTrustService` and pass the returned
  `projectAccess` (and a separately approved mutation/settings facet where required). Omitting it is
  still type-compatible but is behaviorally breaking: the surface now fails closed instead of
  reading or writing the current directory.

### Minor Changes

- 9c19c50: `/fork [name] [--same-dir]` copies the live conversation into a background session.

  The session writes a copy of its own record under a fresh id — messages, system prompt, tool schemas
  and full history, and deliberately not the sandbox snapshot, goal, plan or branch — then spawns a
  background job carrying only `resumeSessionId`. The child restores that record itself, so no
  conversation crosses the child-process boundary and the worker start payload's key set is unchanged.
  The background panel gains an `attach` control that switches the terminal onto the forked session; it
  is a view switch, never a merge, and a missing record or a terminal task is refused with the task's
  own status.

  **`@robota-sdk/agent-framework` is `major` for one reason: `ICommandHostSessionAccess` gains a
  required member.** `forkSession({ name? })` is not optional, so an external implementation of that
  role port stops compiling until it adds the method. Every other change in this set is additive:

  - `agent-interface-execution` — `TExecutionControl` gains `'attach'`.
  - `agent-interface-command` — `TCommandUiIntent` gains `{ type: 'switch-session'; sessionId }`.
  - `agent-subagent-runner` — `ISubagentWorkerComposition` gains the optional `openSessionStore`, and
    the worker resumes a record when the job names one. A composition that registers no store and
    receives no `resumeSessionId` behaves exactly as before.
  - `agent-framework` also gains the fork-record builder, `SessionTurnMemory`, and
    `IAgentBackgroundTaskRequest.resumeSessionId?`; `loadSessionRecord` now returns
    `restoredSystemPrompt`, which makes a record field that was written and never read take effect on
    restore.
  - `agent-executor`, `agent-command`, `agent-transport-tui`, `agent-cli` — the spawn input, the
    `/fork` module and the attach control that carry it to the surface.
- 3c81769: A supervised session accepts attach connections on its control socket.

  - A terminal of the same user sends `{"command":"attach","id","generation","mode":"drive"|"observe","protocol":1}`.
    The session compares the generation with its own. It refuses another generation, an unknown mode or
    protocol, or a fifth concurrent attach. Otherwise it answers `{"status":"attached","driverId":"attach:<n>"}`
    and carries the ordinary session protocol as newline-delimited JSON on the same connection.
  - The driver id is assigned by the session and a client-sent one is ignored. Turns submitted from an
    attached terminal are attributed to it and counted under the new `attach` usage surface.
  - `drive` sends prompts and answers the session's questions under the usual co-drive rules. `observe`
    is read-only and never counts as a surface that can answer, so an unattended session still denies
    its prompts at once.
  - Detaching or crashing ends only that connection: a turn in progress keeps running, a prompt no other
    surface can answer is denied, and the session returns to its unattached posture. A reader that falls
    1 MiB behind is disconnected, and an oversize frame closes only its own connection. Stopping the
    session ends attached connections with it.
  - Commands from an attached terminal carry the remote origin, so pairing, revoking and reading the
    pairing link stay refused. An attached terminal is never an operator approver; supervised sessions
    keep refusing mesh connections that need one.
  - A client may send its first frames in the same write as the handshake; only the handshake line
    itself is held to the control endpoint's line limit.
  - `agent-framework`: the surface a turn was submitted on now reaches its usage observation. It was
    dropped before, so remote-control turns were counted as `unknown`.
  - The terminal client (`robota session attach`) and the view keys come separately.
- 617b795: `robota session attach <id> [--observe]` puts this terminal on a live supervised session.

  - It asks first, on the controlling terminal, naming the session and the role: drive (send prompts,
    answer its questions) or observe (read only). The yes holds only for the process start it named: if
    the session restarted meanwhile, the attach is refused.
  - It needs an interactive terminal. Without one (a script, or an agent running shell commands) it is
    refused and prints the command for the user to run. It is not available as a slash command or a
    model tool.
  - The terminal view shows the conversation so far, then follows the session live: streaming replies,
    tools, other terminals' prompts, queued input and questions. In drive mode it sends prompts and
    `/commands` and answers permission prompts and questions; a question answered on another surface is
    dismissed. Observe mode is labelled read-only and sends nothing but reads.
  - `/exit`, `/quit`, Ctrl-C and Ctrl-] detach. Nothing is sent to the session, so its turn continues and
    it keeps running; stop it with `robota session stop` or from `robota session view`.
  - The attached terminal is the full terminal UI (`renderAttachedApp` in `agent-ui-terminal`).
  - A handshake from a connection that already closed no longer holds one of the session's attach slots.
- 724fabb: External-event grants are given at start, carried exactly to a background session, listed without their
  principal, and revoked by the owner.

  - `agent-framework` (breaking) — `openExternalEventSource` and `ExternalEventIngress.open` take only
    `{ grant, audit? }`: the session builds each grant's verifier from `grant.verifier` with the
    `externalEventVerifierFactory` its host passed when the session was built (without one, no grant opens), and an
    open that supplies a verifier or a factory is refused. `IExternalEventSource.revoke()` stops the grant's queued and running turns,
    refuses its later events as `grant-revoked`, and keeps the label from being opened again. A submission the
    session refuses is `shutting-down` only while it shuts down, and `session-unavailable` otherwise. New command
    host adapter `externalEvents` (`ICommandExternalEventsAdapter`).
  - `agent-ui-terminal` — forwards `externalEventVerifierFactory` from the render options to the session.
  - `agent-interface-transport` — `TExternalEventRefusal` gains `session-unavailable`.
  - `agent-command` — `/events` lists the session's grants (label, principal kind, state, counts) and
    `/events revoke <grant-id>` withdraws one. User-only.
  - `agent-cli` — a grant file (`grantId`, `issuer`, `resource` ending in `/events/<grantId>`, exactly one of
    `subject` or `client`, `scopes`, optional `algorithms` and `rate`) is validated before anything starts, with a
    reason that names the grant and no configured value. `robota --external-event-grant <file>` (TUI) and
    `robota session start --background --external-event-grant <file>` open every grant or fail the start; a
    background session receives its grants through a private file, opens them before it reports ready, and the
    launcher refuses a readiness that names other grants. `robota session events list <id> [--json]` and
    `robota session events revoke <id> <grant-id>` work over the generation-bound control socket, and
    `robota session list --format json` shows each grant's counts. The retired `--external-event-allow` now points
    at `--external-event-grant`.
- d877de2: External events arrive over HTTP: `POST <public-url>/events/<grant-id>`, on a loopback port behind the owner's own
  HTTPS proxy or tunnel.

  - `agent-transport` — `./node` exports the resource-server gate every token-admitted HTTP carrier shares:
    `createBearerResourceServer` (Host and Origin checked against the public URL, trusted-proxy `X-Forwarded-For`,
    a failure-only throttle per address, coarse address classes), `describeProtectedResource` (RFC 9728 metadata
    path and body, RFC 6750 challenges), `serveProtectedResourceMetadata`, `refuseBearerToken` and
    `parsePublicHttpsUrl`.
  - `agent-transport-mcp` — the remote MCP gate is composed from that shared gate; its answers are unchanged.
  - `agent-cli` — each grant is its own endpoint and audience (its resource is `<public-url>/events/<grant-id>`).
    An admitted event answers `202 {"turnId"}`; refusals have an empty body: 401 with the `invalid_token` or
    missing-token challenge, 403 `insufficient_scope` or a revoked grant, 400 a malformed event, 404 an unknown
    grant, 413 a body over 16 KiB, 429 over the grant's rate or the address's failure budget, 503 when the issuer
    or the session cannot take it. `--external-event-port <port>` (required with grants) and
    `--external-event-trusted-proxy <ip>` work on the TUI and on `robota session start --background`. A background
    session writes an owner-only, bounded JSONL trail of refusals and settlements under its supervised directory;
    the TUI reports them on one line each.
- 0d78a17: An MCP server is no longer a carrier for external events: a server connection proves nothing about who wrote a
  message, and external events are now admitted only by a verified access token.

  - `agent-mcp` (breaking) — `MCP_EXTERNAL_EVENT_CAPABILITY`, `MCP_EXTERNAL_EVENT_METHOD`, `IMCPExternalEvent` and
    `TMCPExternalEventListener` are removed, as are `IMCPSession.externalEventsDeclared`,
    `IMCPSession.onExternalEvent`, `IMCPSession.onClose` and `MCPConnectionSupervisor.onExternalEvent`. A server
    that declares `com.<host>.external-event` or sends its notification is served as any other server and the
    notification is ignored. The `zod` dependency is dropped.
  - `agent-cli` (breaking) — `IMcpClientComposition.subscribeExternalEvent` and
    `IMcpServerConnection.onExternalEvent` are removed.
- bfe8ed5: An external event is admitted only by a bearer access token the session verifies itself, and its sender is the
  grant that token matched, never a name in the event.

  - `agent-interface-transport` — `IExternalEventGrant` (a label, an access-token verifier configuration that pins
    exactly one subject or client, the `message` kind, optional turn-rate windows), `IExternalEventDelivery` (the
    token and the event as a carrier received them), the closed `TExternalEventRefusal` set, `TExternalEventAdmission`
    and the content-free `TExternalEventAuditRecord`.
  - `agent-framework` (breaking) — `ExternalEventIngress.open` and `InteractiveSession.openExternalEventSource` take
    `{ grant, verifier, audit? }` instead of `{ id, allowedSenders, authenticate }`, and `receive` takes
    `{ token, event }`. A delivery is refused with a stable word when the token is missing or the verifier refuses
    it, when the token was already spent on an event (`jti`), when the event is malformed or oversize, or when the
    grant is over its rate; nothing refused reaches the queue. An admitted event is attributed
    `external:<grant>:<conversation>`, a payload display name appears in the envelope only as `claimed-name`, and the
    receipt (`TExternalEventReceipt`) answers at acceptance with the turn id. Every refusal and settlement is
    reported to the `audit` sink without content, conversation, name or token. `IAuthenticatedExternalEvent` and
    `IExternalEventReceipt` are removed.
  - `agent-cli` (breaking) — `--external-event-allow` is refused with the reason: a sender name relayed by an MCP
    server does not prove who sent an event.
- 1706d29: `robota session view` attaches to and peeks at sessions.

  - `a` attaches to the selected session to drive it, and `p` peeks at it read-only. Both are offered, in
    the footer and in help, only on a row that is alive, controllable and verified. The view asks first,
    naming the role. The yes is held to the process start the row showed: if the session restarted or
    lost control meanwhile, the attach is refused. Detaching returns to the view, on the same row and
    grouping, without printing the screen-reader line again.
  - **Breaking:** opening a row's linked PR moves from `p` to `o`.
  - The attached view shows the keys for what is on screen: sending, answering a permission, or
    answering a question. With a screen reader it words every line ("Prompt from attach:2: …",
    "Tool started: …", "Permission needed: …") and uses no symbols.
  - Questions wait their turn: a second permission request or question no longer replaces the one on
    screen, and one settled elsewhere leaves the queue.
  - Line breaks inside pasted text become spaces instead of sending the text. In a masked answer they are
    dropped, so a copied key that ends with a line break is kept exactly.
  - `robota session attach` accepts `--screen-reader` and `--no-screen-reader`.
  - The attach client closes a connection that sends more frames than it can hold before the view reads
    them.
- 3ac6c48: Remote MCP servers get a client authentication port. OAuth and a dynamic header helper will plug
  into it without the transport changing.

  - **`IMCPClientAuthenticator`:**
    - A host registers one for one server identity: `authenticatorFor` on the CLI's MCP client
      composition, or `authentication` on `IMCPHttpEndpoint`.
    - The Streamable HTTP transport asks it for headers on every request to that server, after
      admission. Its headers override a static header of the same name.
  - **Failures:**
    - A 401/403 is retried at most once, with fresh authorization, when the authenticator answers
      `retry`.
    - Otherwise the connection is refused with `MCPAuthenticationError`, which is classified as
      `auth`. Neither the credential nor the authenticator's text appears in it.
    - There is never an unauthenticated attempt.
  - **`oauth` and `headersHelper` in a definition** were silently ignored.
    - On a remote server they are now decoded as `unsupportedAuthentication`: the server stays
      listed, and admission refuses it by name (`unsupported-authentication`) instead of connecting
      without the credential.
    - On a stdio server they are a definition problem.
- 9368d00: Advisor escalation: the main model can consult a second model at the decision points it chooses.

  With an advisor configured (`--advisor <profile>[:<model>]`, or the `advisorModel` setting that
  `/advisor` saves; the flag wins), the session gets an `Advisor({ question? })` tool. The advisor reads
  the whole conversation — system prompt, messages, tool calls and results — serialized into one prompt
  and sent with `toolChoice: 'none'`, truncated from the front to fit its window with the system prompt
  kept, and declines when even that does not fit. Its answer comes back framed as guidance to verify;
  an empty or refusing answer reads as declined. Calls are limited to two per turn and a fixed number
  per session, parallel calls in one round share those limits, and a repeated question in the same
  turn returns the earlier answer. A request that was sent counts even when the provider failed (the
  decline is reported by class, never by its text); only a call declined before sending gives its slot
  back.

  Advisor usage, including in-process subagents', is recorded where each turn's usage is recorded —
  the persisted session history, under the advisor's own provider and model — so `/cost`, usage reports
  and resumed sessions include it. `/cost` now totals that history and prices each part on its own
  model, showing "mixed" when more than one model was priced.

  `/advisor <model>` and `/advisor off` change only where calls go, never the tool list, so the main
  model's prompt cache is not invalidated mid-session; the tool is added only when a session starts
  with an advisor. Sending history to a destination (provider type and endpoint host) the main model
  does not already use needs a one-time consent per destination, kept in the user settings file; a
  refusal is remembered for the session. The organization's `allowedProviders` applies, and
  `PRODUCT_DISABLE_ADVISOR=1` turns it off completely. In-process subagents inherit the advisor, bound
  to their own conversation; child-process subagents do not get it.

  **`@robota-sdk/agent-framework` is `major` for one reason: `ICommandHostSessionAccess` gains a
  required member,** `getSessionUsage()`, the session's persisted usage records. An external
  implementation of that role port stops compiling until it adds the method. The rest is additive.

  - `agent-session` — `formatConversationEntries`, the one text rendering of a conversation, now used
    by compaction too. It keeps tool calls and results, marks a user message a peer session sent
    (`user [from "peer:<id>"]`), and JSON-encodes every message onto one line so no content can forge
    another entry; compaction previously flattened all of this. `Session.getProvider()` returns the
    provider the session currently uses.
  - `agent-framework` — `AdvisorController`, `createAdvisorTool`, the advisor spec helpers, provider
    destinations (`describeProviderDestination`, `rememberProviderDestination`), `getSessionUsage` and
    `ISessionUsageRecord`, the `onUsageRecorded` session option, and the optional `advisor` command
    host adapter. Session assembly binds a host-supplied Advisor tool to the session holding it.
  - `agent-command` — the `/advisor` command module; `/cost` reads the session's persisted usage.
  - `agent-cli` — the `--advisor` flag, `advisorModel` setting, per-destination consent store and kill
    switch.
  - `agent-ui-terminal` — a usage line from another source (the advisor, a background task) names that
    source and leaves out the context window it does not have.
  - `agent-session-analytics` — personal usage counts an advisor call's tokens and cost toward its
    turn without counting it as a turn.
- 0d369ce: Remote MCP servers can take their request headers from a header helper.

  - **Declaring one:** `"headersHelper": { "command": "/absolute/path", "args": [...] }` on a remote
    server definition.
    - `${}` templates are refused, as they are for stdio.
    - The shell-string form other clients accept is refused, with a message showing the argv form.
    - `headersHelper` is no longer reported as unsupported authentication; only `oauth` is.
  - **Allowing one:** a helper runs only when all of these hold:
    - its exact command and arguments are listed in `mcpHeaderHelpers` in the user's own settings.
      A project, local, managed or plugin source cannot add to that list.
    - the server's activation is approved. The helper is part of the definition fingerprint, and the
      activation endpoint shows it beside the URL, with arguments quoted and control characters
      escaped.
    - for a `project` or `local` definition, the workspace is trusted.

    Otherwise the server is refused with `headers-helper-not-allowed` or `headers-helper-untrusted`.
    It is never connected with its static headers alone.

  - **Running it** (`agent-cli`):
    - No shell. It runs in the project directory for a `project`/`local` definition, and in
      `the configured user data directory` otherwise.
    - Its environment is the host's without runtime-loading variables (`NODE_OPTIONS`, `LD_*`,
      `BASH_ENV`, …). A `project`/`local` helper also gets no credential-shaped variables.
      `PRODUCT_MCP_SERVER_NAME` and `PRODUCT_MCP_SERVER_URL` are set. For a `project`/`local` helper
      the URL keeps its `${VAR}` references instead of what the environment expanded them to.
    - Limits: 10 s and 64 KiB of stdout. Stderr is discarded. The process tree is killed on timeout
      or cancel.
  - **Its output** (`agent-mcp`, `parseHeadersHelperOutput`):
    - Exactly one JSON object of string values.
    - Refused: invalid or duplicate names (case-insensitive), more than 32 headers, and headers the
      transport owns (`Host`, `Content-Length`, `Transfer-Encoding`, `Connection`, `Content-Type`,
      `Accept`, `Mcp-Session-Id`, `Mcp-Protocol-Version`, `traceparent`).
  - **When it runs:** once per connection, one run at a time, and once more after a 401/403.
    - Requests refused together cost one new run: the reusable `MCPSingleFlightCache` tags each value
      with a generation and drops it only when the refused request used the current one.
    - `IMCPAuthorizationRejection` now carries `authorization`, the object `authorize` returned for
      the refused request, so an authenticator can tell which credential was refused.
    - A reconnect runs the helper afresh. A helper still running when the CLI exits is killed.
    - Failures are `MCPHeadersHelperError` with a fixed reason. Nothing the helper printed reaches an
      error or a diagnostic.
  - `IMCPHttpEndpoint.authenticationRequired` refuses admission (`authentication-unavailable`) when no
    authenticator is registered.
- d4189b9: The rest of the per-server MCP OAuth lifecycle: signing in to a server without a local browser,
  signing out of it with token revocation, and each server's sign-in state in `/mcp`.

  - **`robota mcp login <name> --no-browser`** prints the authorization URL and reads the redirect URL
    the user pastes back (not echoed). `runMCPOAuthLogin` takes `readRedirect` for this; nothing
    listens on the redirect URI then. The pasted URL is held to the loopback listener's rules through
    `createPastedRedirectAcceptor`: it must be the registered redirect URI (same origin and path, no
    user info), carry the sign-in's `state` (compared in constant time), and is accepted once; an
    error redirect is `authorization-denied` without its `error_description`, and the RFC 9207 `iss`
    check applies as before. `openBrowser` now also receives the redirect URI. `readRedirect` gets a
    signal that aborts on cancel or at `callbackTimeoutMs` (5 minutes by default, as for the loopback
    listener); a paste longer than the prompt accepts fails as `redirect-too-long`.
  - **Signing out** (`runMCPOAuthLogout`; `robota mcp logout <name>`; `/mcp logout <serverId>`):
    deletes the stored credential under the refresh lock, then revokes the refresh token and the
    access token (RFC 7009) when the stored issuer advertises `revocation_endpoint`. Revocation is a
    POST through the egress policy that never follows a redirect and is byte-bounded; it authenticates
    the client by `revocation_endpoint_auth_methods_supported` when advertised, otherwise the way its
    refresh does. The local delete always happens. Each token's outcome is reported in `tokens`, and
    overall as `revoked`, `partial`, `unsupported`, `failed` or `not-attempted`, with fixed reasons
    only (new: `revocation-failed`, and `token-type-not-revocable` for RFC 7009
    `unsupported_token_type`). `/mcp logout` also makes the session's authenticator drop the token it
    holds (`IMCPOAuthAuthenticator.forget`).
  - **Sign-in state:** `readMCPOAuthCredentialState` answers `signed-in`, `expired-refreshable`,
    `sign-in-required` or `signed-out` — never anything token-derived. `/mcp` shows it for every
    OAuth server; a server this session was told needs a sign-in reads `sign-in-required`.
    `ICommandMCPActivationAdapter` gains optional `oauthStatus` and `oauthLogout`
    (`ICommandMCPOAuthStatus`, `ICommandMCPOAuthLogoutResult`).
  - **No in-session sign-in:** signing in stays `robota mcp login <server>` in a terminal, since it
    needs the terminal (browser, pasted redirect, hidden secret prompt) a running session owns. `/mcp`
    names that command for a server that needs a sign-in, as does the session's sign-in notice; the
    server name is shown there only when it is safe to paste into any shell — a plain token not
    starting with `-` or `=` — and is otherwise replaced by `<server>` (`shellArgumentForDisplay` in
    `agent-core`; nothing is quoted, since quoting rules differ between shells). Server names in OAuth
    notices have control and format characters escaped.
  - **Refresh hardening:** on `invalid_grant`, the store is read again under the lock; a refresh token
    another holder rotated in meanwhile is kept (and used when still valid) instead of being deleted.
    The expiry skew is capped at half the token's lifetime, so a short-lived token is not refreshed on
    every request; credentials now record `issuedAt` for this.
- 9edae52: Remote MCP servers can authenticate with OAuth: `robota mcp login <name>` signs in, and sessions
  send the stored token.

  - **Declaring it:** `"oauth": { "clientId"?, "callbackPort"?, "authServerMetadataUrl"?, "scopes"? }`
    on a remote server definition, decoded into `IMCPOAuthConfig`.
    - `authServerMetadataUrl` must be `https`. `scopes` wins over the server's metadata and a 401's
      `scope`.
    - A `clientId` needs a `callbackPort`: a pre-registered client's redirect URI is fixed.
    - `clientSecret`, unknown keys and `${}` templates are refused; `oauth` beside `headersHelper`,
      or on a stdio server, is refused.
    - `oauth` is no longer reported as unsupported authentication, and it is part of the definition
      fingerprint.
  - **Signing in** (`runMCPOAuthLogin`; `robota mcp login <name> [--client-secret]`):
    - Discovery is done here, not by the SDK's `discoverOAuthServerInfo`: the protected-resource
      metadata `resource` must be the canonical server URL, the authorization server's `issuer` must
      be the server it was fetched for, the server, authorization, token and registration
      endpoints must be `https`, and the authorization server must advertise PKCE `S256`
      (`pkce-unsupported` otherwise). A 401's `resource_metadata` is never followed to another origin,
      and a server without resource metadata is not guessed at.
      `authServerMetadataUrl` skips resource discovery.
    - Dynamic client registration when there is no `clientId`; PKCE, a random `state` and the
      RFC 8707 resource indicator on the authorization request; the RFC 9207 `iss` checked on the
      redirect when sent, and required when the server promises it.
    - The loopback callback listens on `127.0.0.1`, checks `Host`, answers only `GET /callback` with
      the sign-in's `state` (compared in constant time), once, within 5 minutes, and serves a static
      page that never shows `error_description`.
    - The browser opens by argv (`open`, `xdg-open`, `rundll32 url.dll,FileProtocolHandler`) and only
      for an `https` URL. `--client-secret` asks for the secret without echo (or reads stdin's first
      line) and only for a pre-registered client.
  - **Network:** every OAuth request goes through the egress policy and is capped at 256 KiB.
    `agent-core` adds `postWithEgressPolicy`, which refuses a redirect (`redirect_refused`) instead
    of following it; registration, token and refresh requests use it.
  - **Storage:** `IMCPOAuthCredentialStore` (`get`/`set`/`delete`), keyed by the server's security
    identity and canonical URL together. `createFileOAuthCredentialStore` keeps 0600 files in a 0700
    `the configured user data directory`. The issuer, token endpoint and client (with its secret, if any, and
    the client authentication method dynamic registration returned) are stored with the tokens. A
    sign-in stores its credential under the refresh lock, so a refresh in flight cannot overwrite it.
  - **Sessions** (`createOAuthAuthenticator`, wired for every `oauth` definition):
    - Sends the stored token as `Authorization: Bearer`, refreshing it first when expired — including
      a token cached earlier in the session — and only at the stored token endpoint.
    - One refresh at a time per credential: in a process through `MCPSingleFlightCache`, across
      processes under `createFileOAuthRefreshLock`, re-reading the store once the lock is held. A
      stale lock is taken over, and a lock released, only after it is renamed aside and proven to be
      the one judged — never another process's fresh lock.
    - A 401 rediscovers, then refreshes once and retries; an authorization server that changed clears
      the tokens — compared, under the lock, with what is stored then, so a newer sign-in is kept. `invalid_grant`, or nothing stored, asks the user to run `robota mcp login <name>`. A 403
      `insufficient_scope` fails and names the scope.
    - An `oauth` definition is never connected without the authenticator (`oauth-unavailable`).
  - Failures are `MCPOAuthError` with a fixed reason; no code, verifier, token, secret or
    authorization-server text reaches an error, a notice or a log.
- 4078a72: Model fallback chain. `--fallback-model a,b` (or the `fallbackModel` settings array; the flag wins) names up to three models a turn moves to when its model is overloaded, unavailable or failing on the server. An entry is a provider profile, `profile:model`, a bare model on the primary's provider, or `default`. The move happens only before any output has streamed, lasts for the current turn, and is shown as a system note; entries that cannot be built are passed over and entries outside the organization's `allowedProviders` are dropped with a notice. `FallbackProvider` in agent-framework implements it over the session's provider; `IChatOptions` gains `executionId`, `onModelFallback` and `preserveContextWindow`, `IAIProvider` gains optional `resolveModelRoute`, and the execution loop emits a `provider_fallback` event and attributes requests, call observations, committed replies, the response cache and usage to the model that answered. A turn that ran on more than one model records per-model `modelShares` on its usage observation, which personal usage reports split by model and provider. A `/provider` switch keeps the chain, read again for the new primary.
- 3131209: `robota mcp serve` can serve a remote MCP client as an OAuth resource server.

  `agent-transport-mcp` gains `createMcpRemoteHttpHost`, which admits requests only by an OAuth access
  token checked by an injected `IAccessTokenVerifier`. Its endpoint path and its RFC 9728
  protected-resource metadata path are derived from the `https` public URL, so a proxy prefix works,
  and Host and Origin are checked against that public origin. A refusal has an empty body: `401` with
  `WWW-Authenticate: Bearer resource_metadata="…"` (plus `error="invalid_token"` when a token was
  presented), or `403` with `error="insufficient_scope"`. The token is verified before anything is
  counted, and only failures are counted, per client address, so a valid token is never throttled;
  `X-Forwarded-For` is believed only from a configured trusted proxy. Each refusal goes to an injected
  audit sink as a reason and an address class, never token text. The host stays stateless and issues
  no `Mcp-Session-Id`. The loopback `createMcpHttpHost` is unchanged.

  `agent-cli` adds `--http-public-url`, `--http-host`, `--oauth-issuer`, `--oauth-scopes`,
  `--oauth-allowed-subjects` and `--trusted-proxy` to `robota mcp serve`. It binds an address other than
  `127.0.0.1` only with the public URL and the OAuth settings, and never with `--http-token-file`.
  Refusals are logged on stderr without token text.
- af2f2ad: `/cd <directory>` continues the conversation in another directory.

  - **A move is a new session in the target directory.** In the TUI, the configured CLI saves a copy of the
    conversation where the target's session store will find it, ends the current run through its
    normal end-of-life flow, and starts again in the target directory resuming that copy. The target's
    settings, trust decision, tools, skills and `AGENTS.md` apply, exactly as if the configured CLI had been
    launched there. The process boundary makes the move atomic, so no tool call can straddle it.
  - **The system prompt is kept as recorded**, so a provider's prompt cache survives. One appended
    `<workspace-move>` message tells the model the new directory, and which project instructions now
    apply.
  - **Refused** while a turn is running or a background task is still running, for a missing directory
    or the current one, and for a target a `Cd(...)` deny rule names.
  - **Access never widens:** a restricted session stays restricted after a move, and a trusted session
    takes the target's own trust decision.
  - New contracts: the `workspace-move` host action, `ICommandWorkspaceAdapter` /
    `IWorkspaceMoveRequest`, `InteractiveSession.moveWorkspace`, and the `workspaceMovedFrom` session
    option. The CLI's `--moved-from` and `--restricted-workspace` flags are internal.
- 267af5f: The execution containment seam states where tools run.

  - **`ISandboxClient.filesystem`** (`'shared' | 'separate'`, absent means `separate`).
    - With a **separate** filesystem (E2B, in-memory), every file tool goes through the sandbox, and
      `Glob`/`Grep`, which can only read the host, are withheld. Previously a remote sandbox still
      offered host-reading search tools beside sandbox-writing edit tools.
    - With a **shared** filesystem (OS-level confinement over the host's files), file tools stay on
      the host under the path guard, and only commands go through the sandbox.
  - **`describeExecutionContainment` / `routesFilesThroughSandbox`** name the containment (`host`,
    `sandbox-shared`, `sandbox-separate`) instead of inferring it from an absent value.
  - **`robota doctor` reports `execution.containment`.** the agent runtime composes no sandbox today, so the
    doctor says shell commands run unconfined on the host and the permission rules are the only
    boundary. The CLI composition and the doctor read the same value.
  - **The `Agent` and `BackgroundProcess` tools no longer fall back to `process.cwd()`** when they
    were built without an execution root. They report an assembly error instead, as the file tools
    already did (ARCH-010).
- f336838: One permission evaluation order for every caller. The interactive session, background tasks and
  subagents used to run two different resolvers, so the same call could be decided differently
  depending on who made it. They now share `evaluatePermission`, and a background policy only adds a
  ceiling, an ask-everything flag and the task's own lists to it:

  deny → caller ceiling → unevaluable deny (ask) → never-auto-approve set (ask) → ask-everything →
  bypassPermissions → allow → mode.

  - **`ask` rules.** `permissions.ask` patterns always ask, in every mode including
    `bypassPermissions`. They are matched per command like a deny rule, and are validated at
    construction alongside `allow` and `deny`.
  - **Never auto-approved, bypass included:** removing a critical path with `rm`/`rmdir` (the root, a
    top-level directory, home, the working directory or a parent), and a modify-class write into
    `.git`, the configured project-state directory, `.claude`, `.agents`, `.mcp.json`, `.gitconfig`, `.npmrc` or a shell rc file.
    Files inside an isolated worktree (`the configured project-state directory/worktrees/<name>/…`) are ordinary files. With no
    approver attached, an ask is a denial.
  - **A ceiling is checked before bypass and before any ask.** A subagent's `inherit-allowlist` ceiling
    is now the parent's *effective* rules, read live at spawn: settings, preset lists and command
    auto-allows. It used to be the raw settings file. An unevaluable deny under a policy now asks,
    like everywhere else, where it used to deny outright; with no approver it is still a denial.
  - **Settings layers union `permissions.allow`**, as they already did `deny`. A checked-in project
    file no longer silently discards the user's allow list.
  - **Print mode, `createQuery()` and headless sessions default to `default` mode**, not
    `bypassPermissions`. They have no approver, so a call that would ask is denied. Pass
    `--permission-mode` / `permissionMode: 'bypassPermissions'` explicitly for unattended runs.

  **Breaking:**
  - `@robota-sdk/agent-core` removes `resolvePermissionByPolicy` and `TPermissionPolicyDecision` in
    favour of `projectPermissionPolicy` plus `evaluatePermission`'s new `context` argument.
  - `@robota-sdk/agent-framework` changes the settings merge rule for `permissions.allow`, and the
    default permission mode of `createQuery()` and headless sessions.
- 34e50f0: A new permission mode, `auto`, lets a model classifier approve or block what would otherwise prompt.

  - **What it decides:**
    - Reads and in-workspace edits run as in `acceptEdits`.
    - Commands and other calls the mode leaves open go to the classifier, a side call to the
      session's own model. It sees the call, the working directory and the git remotes, never the
      conversation.
    - A block reaches the model with its reason, so it can take another route.
  - **What still reaches a person, or is refused:**
    - Deny rules and background ceilings apply first.
    - `ask` rules, critical removals and protected paths ask a person.
    - After 3 refusals in a row (blocks, or no usable verdict), or 20 blocks in the session, the
      mode asks a person until one approves.
      With no one to ask, the call is denied.
  - **Allow rules:** in `auto` mode, allow rules that approve any command are set aside while the
    mode is on. Examples are `Bash(*)`, an interpreter (`Bash(python *)`), a package runner
    (`Bash(npm run *)`, `Bash(pnpm exec *)`), `Agent`, `ExecuteCommand` or `Computer`. Narrow
    rules still apply.
  - **Retry:** `/permissions` lists classifier blocks. `/permissions retry <n>` lets that exact call
    run once, unjudged, when the model tries it again.
  - **Turning it on and off:**
    - `--permission-mode auto`, `/mode auto` or `/permissions auto`.
    - An organization turns it off with `disableAutoMode` in the org policy.
  - **New contracts:**
    - `TPermissionMode` gains `'auto'`.
    - `allowRulesForAutoMode` and `isBroadExecutionAllowRule`.
    - `IPermissionClassifier` and `AutoModeGate`.
    - The `permissionClassifier` session option.
    - `Session.retryPermissionDenial`, and `retryDenial` on the permission-mode adapter.
    - The `'classifier'` denial reason.
    - `createModelPermissionClassifier`.
    - The `disableAutoMode` option on `createSession` and `IOrgPolicy`.
- 722e88a: Shell commands can run in an OS-level sandbox: bubblewrap on Linux and WSL2, Seatbelt on macOS.

  - **Confinement:** covers the command and every process it starts.
    - Writes are limited to the working directory, the temporary directories and
      `sandbox.filesystem.allowWrite`.
    - Agent, git-hook, MCP and shell configuration inside the workspace stays read-only.
    - `sandbox.filesystem.denyRead` hides paths from the command.
    - The network is on or off (`sandbox.network.enabled`).
  - **Modes:** `/sandbox` switches between `auto-allow`, `regular` and `off` for the next command and
    saves the choice.
    - In `auto-allow` (`sandbox.autoAllowBashIfSandboxed`), a confined command runs without a prompt
      in `default` and `acceptEdits`.
    - Deny rules, ask rules, critical removals and plan mode still apply first.
  - **Exclusions:** `sandbox.excludedCommands` run unconfined, through the ordinary permission path.
  - **When the sandbox cannot run:** a missing or unusable backend is reported at startup, in
    `robota doctor` and in `/sandbox`, and commands then run unconfined.
    `sandbox.failIfUnavailable` refuses to start instead.
  - **New contracts:**
    - `OsSandboxClient`, `detectOsSandbox`, `bubblewrapArguments`, `seatbeltProfile`.
    - `ISandboxClient.wrapCommand` and `autoApproves`.
    - `IPermissionEvaluationContext.sandboxAutoApproved`.
    - The `commandSandbox` session option.
    - The `sandbox` settings key and the `sandbox` command host adapter.
- a5cc36e: `/permissions` shows the rules the session enforces and the calls it refused.

  - **Rules by source:** each allow, deny and ask rule the gate reads is listed under the settings file
    that declares it. Rules added by a CLI flag, a preset or a command are listed under "this session".
    A rule a settings file declares but the session does not enforce is not shown.
  - **Recent denials:** the latest refused calls, most recent first, with the reason: a rule or the
    mode, the user declining, or no one available to approve.
  - New contracts: `Session.getRecentPermissionDenials()`, `PermissionEnforcer.getRecentDenials()`,
    `IPermissionDenial`, the `permissionRules` host adapter (`createSettingsPermissionRulesAdapter`),
    and `getPermissionRules` / `listRecentDenials` on `ICommandPermissionModeAdapter`. Settings
    provenance now covers `permissions.ask`.
- b70fa3d: `robota --safe-mode` starts a session with every customization off, to rule one out in one run.

  - **Off:** project and user instruction files, skills, custom commands, agent definitions, output
    styles, external presets, plugins, hooks from every settings layer, and MCP servers.
  - **Unchanged:** provider, model, built-in tools and permissions work as usual. Nothing on disk
    changes.
  - **Project access:** the project starts Restricted whatever its trust decision, so safe mode also
    runs in print and serve mode.
  - **Notice:** a line at startup says that safe mode is on.
  - **Embedders:** `startCli({ safeMode: true })` does the same as the flag.
  - **New framework option:** `skipConfiguredHooks` on interactive and headless sessions, also
    carried by the TUI and serve session options.
- 3038eb7: A message from another session is instant messaging: text from an untrusted third party that
  carries no authority. What the model does with it is decided by the session's ordinary permissions —
  rules, permission mode and remembered consent — exactly like the session's own work. The per-origin
  peer policy is gone.

  **BREAKING**

  - `agent-core`: `IPermissionEvaluationContext.peerTurn` is now a boolean. It decides only whether a
    `repliesToPeer` tool exists; every other call in a peer turn is decided as in any turn. Removed:
    `isToolAvailableInPeerTurn`, `isSecretPath`, `IPeerTurnAuthority`, `TPeerReach` (now exported by
    `agent-interface-session-mobility`) and `IToolPermissionProfile.workspacePaths`.
  - `agent-tools`: `Read` and `Glob` no longer declare `workspacePaths`.
  - `agent-session`: `ISessionRunOptions.peerReach` is replaced by `peerTurn?: boolean`, and
    `ISessionOptions.allowPeerChanges` is removed. An ask in a peer turn is answered like any other:
    a consent the operator remembered answers it, and an "always allow" given there is remembered.
  - `agent-interface-session`: `IPeerTurnContext` no longer has `reach`; it carries only the reply
    route.
  - `agent-interface-session-mobility`: `peerReachOf` is removed; `TPeerReach` moves here. A delegated
    turn carries no reach.
  - `agent-framework`: the `peers.allowChanges` setting is removed (an existing value is ignored). A
    peer turn is offered the ordinary tools, plus `peer_reply`.

  **Changes**

  - `agent-framework`: the per-turn statement tells the model the message is an opinion from an
    untrusted third party, not its owner's instruction, and that it decides for itself whether and how
    to act. A message still expands no `@path` and attaches no context reference, and its requests
    still carry no provider-hosted tool, since no permission step can decide one. The session takes
    at most 6 messages a minute and 30 an hour from each sender for a turn; a message over the limit
    is refused with a reason the sender receives. A prompt answer given in the name of a `peer:` or `external:`
    driver is ignored. External-event turns keep their tool-less baseline.
  - `agent-cli`: incoming peer turns carry only their reply route.
- 4dd45cc: `/peers` shows how each other local session's workspace relates to this one's: `same worktree`,
  `same repo`, `different repo`, or `workspace unknown`.

  A session now publishes a workspace claim with its rendezvous entry — the root commits reachable
  from HEAD, a SHA-256 of its normalized `origin` URL (never the URL itself), and the real path of its
  worktree — and re-reads it as it runs, so a first commit or a checkout does not leave it stale. The
  reader does not take the claim as written: it reads git at the claimed path itself, and a claim whose
  contents disagree is shown as `workspace claim mismatched, not believed` and relates to nothing. Those
  git reads are local-only and asynchronous, run only for the view that shows the relation (and for
  the sender of an incoming peer message), and are cached per announcement. The relation also reaches
  the peer-turn origin, computed by the receiver; a relation the sender put on the wire is discarded,
  and the admission never carries it.

  The relation is display and routing information only and is never an authorization input.

  Additive: `agent-interface-session-mobility` exports `TWorkspaceRelation` and gains the optional
  `IPeerOrigin.workspaceRelation`; `agent-framework`'s `ILocalPeerSummary` gains the optional
  `workspaceRelation` and `workspaceClaim`, and `ICommandLocalPeersAdapter` the optional
  `listWithWorkspace()`.
- ec5e477: Add a credential store port (`ICredentialStore` in `agent-core`) and keep the CLI's secrets behind it: the OS keychain through the optional `@napi-rs/keyring` binding (macOS Keychain, Windows Credential Manager, Linux Secret Service), else an owner-only file under `the configured user data directory`. The backend is chosen at first use, recorded, and named by `/remote-control status`; a recorded keychain that stops working fails closed instead of degrading to the file.

  The remote-control host identity key moves into the store. The old `the configured user data directory` may have been copied by backups or dotfile sync, so it is not carried over: on the first run after upgrading a new host key is generated, the old file is removed, and the operator is told once that trusted devices must pair again.
- e15e22b: Two of one user's devices can connect to each other over WebRTC, admitted by the device handshake.

  - `agent-transport-webrtc` — `DeviceMeshNode` keeps one connection per device pair, in either role: the
    device with the lower id offers and the other answers, so concurrent attempts resolve by rule. Both
    roles bind the handshake to the certificate the DTLS layer verified and take one remote description
    with exactly one fingerprint; before admission only handshake frames cross, and a connection counts
    as admitted only once both sides admitted each other. Each connection gets its own DTLS certificate
    (`createDtlsKeys`). A new attempt never displaces an admitted connection until it is admitted
    itself, and attempts per pair are paced. Lists adopted in a handshake, or handed over through
    `refresh`, apply at once, and a device they revoke loses its connection. Signaling runs through
    `IMeshRelay`: `WsMeshRelayClient` for the self-hosted relay's `presence` / `message` frames
    (topics capped per source and relay-wide), `createInMemoryMeshRelayHub` for tests.
  - `agent-remote-pairing` — the pair's two relay inbox topics, one per direction, come from their
    pairwise secret (`derivePairRendezvous(...).relayInbox()`).
  - `agent-cli` — a device holding the signing key reissues its roster and revocation list before they
    expire while an interactive session runs. The host can open this device's mesh endpoint from the
    identity under `the configured user data directory`, saving newer lists a peer hands over; no command starts it yet.
  - `agent-command` — `/devices add|join` still reports that enrolment is not available yet.
- 28fa8a7: `/devices add` and `/devices join` enrol a new device into your devices.

  - On a device that holds the signing key, `/devices add` shows a one-time code on the terminal. It
    works once, for five minutes.
  - On the new device, `/devices join [name]` asks for the code on the terminal, creates the device's
    keys, and meets the other device through the signaling relay in
    `transports.webrtc.options.relayUrl`. Both devices need that setting.
  - The new device proves the code over the WebRTC connection's DTLS fingerprints before anything else
    crosses, so a relay in the middle cannot enrol anyone.
  - Both devices then show the same six digits, and both operators compare them and confirm. Someone
    who saw the code cannot choose the digits: the new device commits to its part before it sees the
    existing device's.
  - Only when both operators say yes does the existing device certify the new one and issue a new
    roster. The new device keeps its identity only once the chain it receives verifies.
  - A wrong, expired or already used code is refused. So is a code after a few failed attempts. When
    either operator declines, nothing is issued or kept.
  - The code appears only on the two terminals. It never reaches history, transcripts or the model. A
    code typed as a command argument is refused. Both commands stay user-only and refuse remote
    surfaces.
  - `agent-remote-pairing`: enrollment codes, the enrollment proof, the signed request with its
    commitment, the short authentication string and the frame decoder.
  - `agent-transport-webrtc`: `dialEnrollment` and `listenForEnrollment` provide a data channel bound to
    the negotiated fingerprints.
- 44fc732: Add `/devices` for this device's identity among the user's devices: `list`, `init` (creates the identity: a recovery phrase, the master-certified signing key, this device's keys and certificate, the first roster and revocation list), `revoke <device-id>` (signing key only, no phrase; confirmed at the terminal) and `recover` (rotates the signing key from the phrase and revokes the old ones). Enrolling another device (`add` / `join`) comes with the device connection.

  The recovery phrase never enters the session: it is shown once and read with no echo on the controlling terminal (opened apart from the session's input), on the alternate screen that is cleared afterwards, and never reaches prompt history, conversation history, transcripts, traces or the model. Without an interactive terminal the phrase commands refuse. `/devices` is operator-only: never model-invocable and refused from remote surfaces. Private keys live in the host credential store; certificates, roster, revocation lists and sequence marks are kept in owner-only files under `the configured user data directory`.

  `agent-remote-pairing` adds `isRecoveryPhraseWord`, so a phrase can be checked one word at a time.
- 4f49d14: The device mesh can be turned on, and `/peers`, `/handoff` and `/devices` reach the user's other devices.

  - New user setting `transports.mesh.enabled` (default `false`). When it is `true`, an interactive
    session opens the device mesh at startup and closes it on exit. Only the user settings count; a
    project's settings cannot turn it on. Print and serve runs never open it, and a device without an
    identity is told to run `/devices init`. Only one session of a device opens it at a time; another
    session on the same device says so in `/devices` and links nothing.
  - By default a linked device may send messages, files and sessions. Each file and each session still
    waits for the operator's yes on this machine's terminal; with no terminal the answer is no.
    Delegating, observing and driving stay off unless `transports.mesh.options.capabilities` lists
    them.
  - A message from a linked device arrives like one from a session on this host: a peer turn with no
    authority, attributed to the device the handshake proved, under the same rate limit and
    conversation limits.
  - `/peers` lists linked devices beside the sessions on this host; `/peers send` and
    `/peers send-file` take a device id. `/handoff` lists linked devices and pushes the session to one.
    Files arrive in the usual place aside, and sessions are saved without starting.
  - `/devices` shows whether the mesh is on, how this device finds the others, and which are linked.
  - The mesh uses the relay at `transports.webrtc.options.relayUrl` when one is set. Without one it
    finds devices on the local network and over the public ways in `transports.mesh.options`.
  - `/peers`, `/handoff` and `/devices` stay user-only. Their descriptions tell the model they cover
    linked devices.
  - `agent-framework`: the `/peers` port can list linked devices (`listDevices`, `ILinkedDeviceSummary`).
  - `agent-command`: the `/devices` port can report the mesh (`meshStatus`, `IDevicesMeshStatus`).
- e15e22b: The Node WebRTC transport runs on `node-datachannel` (libdatachannel, DTLS by OpenSSL). The DTLS stack
  verifies handshake signatures, so a channel binding names the party that holds the certificate's key.
  It is an optional dependency with a prebuilt binary per platform; where it cannot load, the WebRTC
  transport reports itself unavailable instead of falling back to another implementation.

  - `agent-transport-webrtc` — `RtcPeer` / `RtcChannel` wrap one connection; `loadDataChannel` replaces
    `loadWerift` (and the `loadWerift` option becomes `loadDataChannel`). Every connection has its own DTLS
    certificate, no ICE server is contacted unless configured, and `werift` is no longer a peer dependency.
    A pairing peer that finishes the handshake first and speaks at once no longer has that frame dropped: it
    is held until this side accepts, and discarded if it does not.
  - `agent-cli` — depends on `node-datachannel` (optional) instead of `werift`.
- 007fd90: Authority per connection: pairing stays with the local operator, and driving needs the operator's yes.

  - `agent-interface-session-mobility` — `ConnectionAuthority` decides what one connection may do.
    `presence` and `message` are allowed; `delegate` and `handoff` ask the receiving operator for every
    request; `observe` and `drive` ask once per connection. With no `IOperatorApprover` the answer is
    no. `authorizeDelegation` turns an approved task into a peer turn from where admission placed the
    peer, ignoring anything else on the request, so the receiver's policy decides what it may do.
  - `agent-transport-webrtc` — `connectionApproval` asks the operator before a connection reaches the
    session, after every proof has run. Frames the peer sends meanwhile are held (bounded) and delivered
    only after a yes. A channel that closes first withdraws the question (the approval context carries
    an `AbortSignal`), and a later answer admits nothing. A first-pairing device is pinned for
    reconnect only once it is admitted.
  - `agent-command` — `/remote-control enable` and `revoke` from a connected surface are refused, and
    `status` never shows a connected surface the pairing link.
  - `agent-framework` — the `remote-control-enable` host action runs only for the operator's own
    command, whichever command asked for it.
  - `agent-cli` — every remote-control connection, a returning trusted device included, is put to the
    operator on the host terminal; without an interactive terminal it is refused.
- c7f9203: Connected sessions can send each other files.

  - `/peers send-file <session-id> <path>` sends a copy of any file the operator can read to another
    live session on this host.
  - The model sends a file only through the `peer_send_file` tool. Every call asks the user, showing
    the path, size, hash and destination; no permission mode, rule or remembered consent answers it.
    The tool reaches only files inside the workspace whose path does not look like it holds secrets
    (`.env*`, `~/.ssh`, keys and credentials), and it does not exist in a turn a peer's message started.
  - The receiving operator approves every file. A received file is kept as an inert copy (mode 0600)
    under `the configured user data directory<sender>/`. It is never run and never placed in the model's context.
    The conversation is told only its name, size and sha256. A name that leaves that directory is
    refused, a symbolic link is never written through, and nothing is overwritten.
  - Transfers travel on a channel of their own (a separate connection on this host, a separate data
    channel between devices), in chunks the receiver paces, up to 32 MiB, and are kept only when the
    whole content matches the offered sha256. A transfer that ends early is discarded; there is no
    resume.

  **API**

  - `agent-interface-session-mobility`: the `file` capability, which asks the operator for every
    request; `ConnectionAuthority.authorizeFile`; `IFileOffer` and `IFileFrameChannel`.
  - `agent-transport/node`: `sendFileOverChannel` and `receiveFileOverChannel`, the carrier over any
    `IFileFrameChannel`; `DEFAULT_MAX_FILE_BYTES`.
  - `agent-transport-webrtc`: `IDeviceMeshLink.openFileChannel` and `onFileChannel`.
  - `agent-remote-pairing`: `file` joins `DEVICE_CAPABILITIES`. A device certificate that names it is
    refused as malformed by an earlier version.
  - `agent-core`: `IToolPermissionProfile.notInPeerTurn` withholds a tool from a turn a peer's message
    started.
  - `agent-framework`: `ICommandLocalPeersAdapter.prepareFile`.
- 004fe7f: `/handoff` moves a session over a real connection.

  - `/handoff <session-id>` pushes this conversation to another the agent runtime session on this machine. The
    same carrier also runs between two of the user's devices over their mesh connection; no command
    opens that connection yet.
  - A hand-off is push-only: only the operator of the session that holds it starts one. A session or
    device that asks another for its session is refused.
  - The source signs a grant for that one transfer over that one channel with its device key, so a
    hand-off needs the device identity from `/devices init`. The receiving side checks it against the
    sender's certificate, then asks its own operator; without a yes nothing is sent.
  - The session travels on the file-transfer carrier, is kept aside until it matches the manifest, and
    is saved without being started. The operator there resumes it with `robota --resume <id>`.
  - The source gives the session up, and ends, only once the receiving side confirms it saved it.
    Every other outcome leaves the session where it was; if the confirmation is lost, `/handoff` to the
    same session again resends the same transfer, which the receiver settles without saving it twice.
    Peer attribution (`driverId`, `turnSource`)
    travels with it.
  - `/handoff` stays user-only. Its description tells the model to suggest the command to the user.
  - `agent-transport-webrtc`: an admitted mesh link exposes the DTLS fingerprints it is bound to, and
    `judgeHandoffGrant` is exported.
  - `agent-interface-session-mobility`: a hand-off carrier may move the sealed payload whole
    (`sendPayload`), the destination verifies it with `receivePayload`, and the source can report its
    open transfer (`status`) and abandon it for any refusal the destination names.
- 189c21e: The device mesh can find and signal a peer device beyond the local network, through public
  infrastructure that sees only signed ciphertext.

  - **Rendezvous records (BEP 44):** each device publishes, per peer, its connection hints and the newest
    device revocation lists it holds as mutable items on the BitTorrent Mainline DHT (`bittorrent-dht`,
    directly over UDP), or through pkarr relays (`createPkarrRelayStore`, for clients that cannot reach
    the DHT). Every record is signed by a one-time key of the pair, direction, epoch and purpose, stored
    under a rotating salt, AEAD-sealed and padded to a fixed size; publish times are jittered per pair.
    Lookups read the peer's records at the current and adjacent epochs and reject anything that does not
    verify or open for the pair. Lists too large for one record are split into fixed-size chunks.
    `MeshDht` is the candidate source and publisher, and its `latestLists` feeds the freshness lookup
    before a remote admission with every list candidate found, newest first.
  - **Nostr signaling:** `NostrMeshRelay` carries live SDP/ICE as ephemeral events on several relays,
    under per-epoch, per-direction keys and kinds, with our own AEAD over the payload and no tags.
  - **Order:** `DiscoveringMeshRelay` tries the address cache, mDNS, then DHT records for candidates,
    and when none answers the signaling carriers in order — Nostr, then the self-hosted relay. A
    carrier that carries no admission in time is set aside for the next one.
  - **Defaults:** `DEFAULT_NOSTR_RELAYS` and `DEFAULT_PKARR_RELAYS` list well-known relays of several
    operators; `transports.mesh.options` (`dht`, `pkarrRelays`, `nostrRelays`) replaces them, parsed by
    the CLI's `parseMeshInternetSettings`, and `openDeviceMesh` takes them as `internet`. No command
    starts the mesh yet.
  - `agent-remote-pairing`: `signingSeed`, `sealRecord` and `openRecord` take a record purpose
    (`hints`, the default and unchanged; `revocation`; `signal`), and two tag purposes are added. The
    device handshake's `fetchLatestLists` may return several candidates per list kind; each is verified
    and the newest that verifies counts, so a forged "newer" list cannot hide a real one.
  - `agent-cli` declares the mesh's runtime dependencies (`bittorrent-dht`, `nostr-tools`,
    `multicast-dns`), which its bundle leaves external.

  **Breaking (pre-release, hence minor):** `IDiscoveringMeshRelayOptions.advertiser` becomes
  `advertisers` (a list).
- 963a4e0: Where no direct path joins two of one user's devices, a TURN relay on one of the user's own devices carries the
  connection.

  - `agent-transport-webrtc` — `TurnServer`, a pure-JavaScript TURN server over UDP (Allocate, Refresh,
    CreatePermission, ChannelBind, Send/Data indications, ChannelData, long-term credentials) with quotas for
    allocations per owner and in all, relayed bytes per second per owner, and allocation lifetime, and an optional
    relayed-port range for a relay behind a NAT. Only what MESSAGE-INTEGRITY covers is read. Requests nobody has
    authenticated are answered at a limited rate (per source and in all) and never with more bytes than they
    carried, and forwarding into private ranges can be turned off (`allowPrivatePeers`). `MeshTurnRelay` runs it
    for the devices of the roster: each pair derives a short-lived credential of its own (`meshRelayCredential`), a
    device the lists drop or revoke can no longer allocate and loses its allocations. `DeviceMeshNode` takes
    `relays` (the relays paired devices advertise, then configured TURN servers, and `relayOnly`) and
    `relayServer`; a connection that needs a relay and has none is refused with `MeshRelayNeededError`, which says
    why a relay was needed and carries the direct attempt's failure. `MeshDht` publishes this device's relay
    endpoints in the sealed hints records (`relayEndpoints`) and reads the peers' (`relayAdverts`). DTLS stays end
    to end; the relay only forwards it.
  - `agent-remote-pairing` — the pair rendezvous derives a `relay-user` tag and `relayPassword`, the relay
    credential's password for one direction and username.
  - `agent-cli` — `transports.mesh.options` takes `relay` (`serve`, `port`, `host`, `publicAddress`, `relayPorts`,
    `allowPrivatePeers`), `turnServers` and `relayOnly`. When the mesh is on, the session's mesh runs the relay,
    advertises it to paired devices only, and uses the fallback order; `/devices` names the relays, and a device
    that needs a relay is reported once with why. Running a relay, or relay-only without TURN servers, needs the
    DHT or pkarr relays, which carry a relay's address to the other devices; a setting that could not work is
    refused, naming it.
- 5e924ee: Two of one user's devices can find each other on the local network before the relay.

  - `agent-remote-pairing` — `derivePairRendezvous` derives every place a device pair meets from their
    pairwise secret, separated by direction: rotating tags (hourly epochs, looked up one epoch either
    way), the seed of each epoch's one-time signing key, sealed connection-hint records, and the relay
    inbox topics. It takes the lists in force and refuses a device they do not name with the same
    key-agreement key, or revoke, so a rotated or revoked key stops deriving.
  - `agent-transport-webrtc` — `startLanMeshRelay` / `DiscoveringMeshRelay` look for a peer in the
    address cache, then with mDNS (`MeshMdns`, over `multicast-dns`), then on the self-hosted relay, and
    carry signals to the peer's direct endpoint (`startMeshLanListener`) on rotating pairwise topics,
    sent only as hashes. An endpoint must prove it holds the pair's topic before it carries signals,
    and is set aside when no admission follows. The mDNS announcement names no product, device or
    host, pads its instance count with names that hold for the epoch, and answers queries at a bounded
    rate. Discovery yields candidates only: admission is still the device handshake, and an address is
    remembered only after an admission it carried.
  - `agent-cli` — the device mesh endpoint can look on the local network (`lan` option), remembering
    the addresses that worked in an owner-only `the configured user data directory`; no command starts
    it yet.
- 18b52cc: Built-in commands are offered to the model deliberately, each described for the model, and never
  with a trust, credential or permission-widening action.

  - `agent-interface-command` — `ICommand` gains `modelDescription?` (what the model is told, beside the
    short `/help` line), and `modelInvocable` on a subcommand entry now narrows what the model may run.
  - `agent-framework` — `ISystemCommand` gains `modelDescription?` and `modelRequiresPermission?`.
    Once any subcommand of a model-invocable command declares `modelInvocable`, the model may run only
    the bare command and the subcommands declared `true`; everything else, including an alias or an
    undeclared subcommand, is refused before the command runs. The model-facing descriptor lists only
    that subset. A model-requested monitor's command is now decided by the shell tool's gate (its
    Bash/Shell rules, the mode and the prompt) and a refusal rejects with the new
    `MonitorCommandRefusedError`. The `scriptedSession` test harness accepts `permissions` patterns.
  - `agent-session` — `Session.checkToolPermission(toolName, toolArgs)` decides an action that has a
    tool's effect by another route: that tool's PreToolUse hooks, then the gate's rules, mode,
    remembered consent and prompt — never the command sandbox's auto-approval, since the action does
    not run inside the sandbox.
  - `agent-framework` also: `ICommandMCPActivationAdapter.userActionSurface?` tells `/mcp` whether the
    user can type a session command, so the model's status names the terminal sign-in otherwise.
  - `agent-command` — `/context` (bare and `list`), `/cost` (the report, not `budget`) and `/mcp`
    (`status` only, without a prompt) are now model-invocable; `/memory approve` and `/memory reject`
    are now user-only; the model's `/monitor` is decided by the shell gate rather than by consent to
    the command's name. Every model-invocable command carries a model-facing description. The model's
    `/mcp status` shows only safe names, states and the command to suggest, and a caller that does not
    identify itself gets that view. `/context list` accounts only for turns still in context. New
    `mcpUserActionNotice`, `mcpUserActionCommand` and `mcpUnavailableServersNotice` build the fixed
    notices.
  - `agent-command-workflows` — `/workflows` carries a model-facing description.
  - `agent-mcp` — `createDiscoveredTool` accepts `authFailureNotice`: a call the server refuses for
    authentication returns that host text instead of the generic failure.
  - `agent-cli` — an MCP server that did not start because the user must approve it, trust the
    workspace or sign in is named to the model at the start of an interactive session with the
    command to suggest, and a
    signed-in OAuth server that refuses a call tells the model to suggest `/mcp login <server>` — or, in print and serve runs, the terminal
    `robota mcp login <server>`.

  A command whose bare form is a complete action declares `runsBare`, so choosing `/cost` or `/mcp`
  from the autocomplete menu still runs it even though they now declare subcommands.
- 9843fe6: Sign in to a remote MCP server from inside a session, and use its tools without restarting.

  - **`/mcp login <server> [--no-browser]`** runs the same per-server OAuth sign-in as
    `robota mcp login` (discovery checks, PKCE, `state`, RFC 9207 `iss`, RFC 8707 resource, the
    loopback listener, the lock-guarded store). It opens the browser through the argv opener; with
    `--no-browser`, or when no browser can be opened, it shows the authorization URL and asks for the
    redirect URL in the session's own prompt (masked), held to the same rules as a pasted redirect in
    the terminal. A failed, refused, timed-out or cancelled sign-in changes nothing and is reported by
    a fixed reason only. `/mcp login <server> --client-secret` is refused: a secret is never typed into
    a session, and `robota mcp login <server> --client-secret` is named instead (also after a failed
    token exchange for a pre-registered client). `/mcp` stays user-only (`modelInvocable: false`).
  - **Connected in the same session:** after a sign-in, a server that could not connect for want of
    one goes through the normal admission (approval, fingerprint, trust) and connects, and its tools
    are offered from the next message; a server that was already connected is admitted again and
    reconnects, and its authenticator drops what it held and reads the new credential. A tool left out
    because the session already has its name is reported, and only tools actually added get
    provenance. In browser mode the authorization URL is shown in the session prompt before the
    browser opens, where the user can also choose to paste the redirect instead or cancel.
  - **`runMCPOAuthLogin`** takes `readRedirectWhenBrowserFails`: when `openBrowser` rejects, the
    loopback listener stops and the pasted redirect is read instead, for the same redirect URI. The
    loopback listener's time limit now runs from its first `wait()` — once the authorization page is
    handed over — so time spent at a prompt before the browser opens does not count against it.
  - **`Session.addTools`** (and `ICommandSessionTools.addTools`) offers tools that became usable
    mid-session, through the same permission gate and — via `ISessionOptions.wrapAddedTools`, which
    `createSession` sets — the same edit-checkpoint and reversible-execution wraps as the assembled
    tools. A name the session already has is left out, never replaced. Calls are serialized, and tools
    added while a turn runs are applied when the next turn starts, so a turn's rounds all see one
    tool list and the prompt cache misses once, at that boundary.
  - **Breaking (`agent-framework`, major):** `addTools` is a new required member of the
    `ICommandSessionTools` role port (and so of `ICommandSessionRuntime`). A host that implements the
    port itself must add it; one that passes an `agent-session` `Session` already has it.
  - **`ICommandMCPActivationAdapter.oauthLogin`** (`ICommandMCPOAuthLoginRequest`,
    `ICommandMCPOAuthLoginResult`, `ICommandMCPOAuthRedirectPrompt`) is the port behind it.
  - The sign-in notice and `/mcp status` now suggest `/mcp login <server>` in a session and
    `robota mcp login <server>` in a terminal; the server's name is shown only when it is safe to paste
    into any shell, otherwise `<server>`.
- 7b72344: Every client can offer the session's commands and skills and show its status. The GUI uses them as a
  desktop-style composer.

  - `agent-interface-session` is **`major` because `IInteractiveSession` gains required members**:
    `ISessionCommands.listSkills()` and a `statusRead` capability, `getStatusSnapshot()`. The snapshot
    holds session, model, permission mode, effort, context and goal. An external implementation stops
    compiling until it adds both.
  - `agent-transport` is **`major` for the same reason on `IProtocolSession`**. It also gains the wire
    messages `get-commands` → `commands` and `get-status` → `session_status`. Both are reads that the
    observe role may send.
  - `agent-interface-command` gains `ICommandSkillListEntry`, moved from `agent-framework`, which
    re-exports it unchanged.
  - `agent-ui-web` is **`major` because its state changes shape**:
    - A command's outcome and a finished turn's tool calls are now conversation entries: `messages` is
      `TConversationEntry[]`.
    - The `uiIntentNotices` list, `dismissUiIntentNotice`, `applyUiIntentEvent`,
      `removeUiIntentNotice` and `IUiIntentNotice` are removed. An intent now answers with an info
      line in the conversation.
    - Session notices keep only `session-error` and `protocol-error`.
    - The state gains `commandCatalog` and `sessionStatus`.
  - `agent-command` registers `/theme` and `/keybindings` even without a terminal. They then answer
    that they belong to the configured CLI terminal, instead of being unknown.
  - `agent-framework`:
    - `InteractiveSession.getStatusSnapshot()`.
    - The main-thread row previews the last chat message instead of the last record's type.
  - `agent-cli` serves the full GUI web app, renamed from `agent-cli-web` to `agent-gui-web`, on
    `robota --serve --open`.
- 9ecffed: `robota daemon start | status | stop | unlock` runs one long-lived runtime per workspace for clients to attach to.

  - **What a daemon is.** A supervised session marked as the workspace's daemon.
    - Its control socket answers `connect` with the loopback WebSocket address, and only to a caller that names the daemon's current start.
    - The token never touches disk or argv. The daemon removes it from its own environment, so its tools do not inherit it.
  - **Starting.** `daemon start --json` prints one line, `{"id","url"}`, for a client host to read.
    - Starts in one workspace take turns through a lock.
    - A lock left behind by a start that is gone is never removed automatically. The start refuses and names `robota daemon unlock`.
    - A daemon that cannot hand over its address fails its start and is not left running.
  - **The desktop app attaches** to the workspace daemon and starts one only when none is running.
    - Closing the window leaves the daemon running.
    - If the daemon stops while the window is open, the window says so and offers Reconnect.
  - **`agent-ui-web`.** The WebSocket session client reports when its retries are exhausted (`onGiveUp`, and `onConnectionLost` in `useWsSession`).
- 6ae3f28: A served runtime can list its workspace's sessions, start a new one and switch to another without the
  process or any client connection restarting. The GUI shows them in a sessions sidebar.

  - `agent-interface-session` is **`major`** for two reasons:
    - It adds `ISessionListing`, `ISessionDirectory` and `ISessionSwitchedEvent`.
    - `IInteractiveSessionEvents` gains a required `session_switched` event. An exhaustive map over the
      event names stops compiling until it classifies the new event.
  - `agent-transport` is **`major`** for the same kind of reason:
    - It adds the wire messages `list-sessions` → `sessions`/`sessions_error`, `new-session`,
      `switch-session`, and the broadcast `session_switched`.
    - It adds a `sessionDirectory` handler option. A refusal to switch comes back as a
      `protocol_error` carrying the reason.
    - An exhaustive map over message types must add the new variants.
  - `agent-transport-ws` passes a configured `sessionDirectory` to every connection.
  - `agent-framework` is **`major` because `IRuntimeHostHandle.session` is now a `SessionSlot`**, not the
    `InteractiveSession`, and `bindTransports` receives the slot.
    - The slot is an `IInteractiveSession` that forwards to the current session. Members outside that
      interface are read through `host.session.current`, which changes on a switch.
    - Adds `InteractiveSession.whenInitialized()`.
    - Exports `listUnreadableSessions`.
  - `agent-ui-web` is **`major`**:
    - `IWsSessionState` gains session listing state and actions.
    - It adds a `SessionSidebar`.
    - `/resume` opens the sidebar.
  - `agent-cli`: `robota --serve` provides the session directory, and refuses a switch that would lose
    work in progress. External-event grants belong to the run: a switch reopens them on the new session,
    as the TUI already does.
  - External-event grant history (spent tokens, rate windows, revocations) belongs to the run. The new
    option `externalEventGrantHistory` (from `createExternalEventGrantHistory()`) is shared by every
    session that a served runtime or the TUI builds. A session switch therefore replays no spent token
    and resets no rate limit. The TUI previously had this gap when it switched sessions.
- 57f57f5: A daemon keeps several sessions live, and each client is bound to its own: one client's switch moves
  only that client.

  - `agent-interface-session`: `ISessionBinder`/`ISessionBinding`, the session-change refusal codes with
    `isSessionChangeRefusal`, and listing rows that may say `live` and `clients`.
  - `agent-framework`: `SessionPool` and `SessionChangeRefusal`.
  - `agent-transport` (**major**): a new server frame, `session_change_failed`, which an exhaustive
    consumer must handle. A refused `new-session` or `switch-session` now answers with it, carrying a
    `code`, instead of `protocol_error`; both requests take an optional `requestId` that it echoes.
  - `agent-transport-ws`: the `sessionBinder` option binds each connection to its own session and
    releases the binding when the connection closes.
  - `agent-cli`: `robota --serve` and the daemon keep up to four sessions live. Each WebSocket client and
    attached terminal is bound to its own session; leaving a busy session is no longer refused, and only
    the last driver of a session with a pending prompt is kept from leaving it. Grants and the supervised
    name stay on the runtime's first session, and its reported activity covers every live session.
  - `agent-ui-web`: a refused new or switch shows the host's reason as a notice (an older host's
    `protocol_error` still does); the session sidebar marks live sessions and counts the other clients
    on each; after a reconnect to a host that keeps sessions live, the GUI returns to the session it was on.
  - `agent-ui-terminal`: an attached terminal shows why a switch was refused, and the picker's switch
    stays pending until the host answers; the session picker marks live sessions and their clients.
- ba822c1: An attached client reads a workspace entry's detail, stops a waiting self-paced loop, completes
  subcommands, and sees status changes another client made.

  - `agent-interface-session` (major): `IInteractiveSession` gains the required roles
    `ISessionExecutionDetail` and `ISessionSelfPacedLoopControl` (`TWaitingLoopStopOutcome`), and the
    exhaustively mapped event map gains `status_changed`.
  - `agent-transport` (major): `IProtocolSession` gains both roles; the wire unions gain
    `read-execution-detail`, `stop-waiting-loop`, `execution_detail`, `execution_detail_error` and
    `waiting_loop_stop`; `status_changed` is pushed as `session_status`; `isObserverMessageType` is
    exported from the root and `./client`.
  - `agent-interface-command` (minor): `ICommandListEntry` gains optional `argumentHint` and
    `subcommands` (`ICommandSubcommandEntry`).
  - `agent-cli` (minor):
    - `robota session attach` and an attach from `robota session view` open the full terminal UI,
      the one `robota --attach` opens, in drive mode or, with `--observe`, read-only. The reduced
      attached view is gone.
    - A served runtime names each of its sessions after the session's first real turn.
  - `agent-framework` (minor):
    - `InteractiveSession` gains `stopWaitingSelfPacedLoop(reason?)`: it stops the one waiting loop,
      or stops none and names `/loop stop` when several wait. `SessionSlot` forwards it and
      `readExecutionWorkspaceDetail`.
    - The session emits `status_changed` when its mode, model, effort, goal or name changes, after a
      command, a turn, a rename or a goal or plan transition.
    - A new option `autoName: true` makes the session name itself once, after its first turn, with its
      current provider; it keeps a name it already has and lets a rename made meanwhile win. Off by
      default.
    - The command catalog carries each command's `argumentHint` and `subcommands`.
  - `agent-ui-terminal` (major):
    - The full terminal UI attached to a host's session reads a workspace entry's detail, sends input
      to a background task, stops a waiting self-paced loop on Esc, and completes subcommands.
    - `renderAttachedApp` takes `mode: 'drive' | 'observe'` (default `'drive'`) and `announce`. In
      observe mode the terminal sends only what an observer may send, refuses prompts, host commands,
      abort and loop stop with a read-only notice, still runs `/exit` and its own commands, and its
      status bar says it is observing. `ITuiChannelSnapshot` gains `readOnly`.
    - The in-process terminal no longer names sessions; it builds its session with `autoName: true`.
      `ITuiInteractionChannelOptions.onAutoNamed` is removed.
- 6e6b06b: `robota --attach` puts the full terminal UI on this workspace's running daemon.

  - **`agent-ui-terminal`:**
    - `renderAttachedApp` renders the same App over a wire connection, through `WireTuiChannel`, a second implementation of the TUI's channel port.
    - Leaving detaches; the daemon keeps running.
    - The session picker lists and switches the daemon's sessions. It opens on the daemon's answer to `/resume`; a daemon that cannot list its sessions says why instead.
    - With no saved sessions to resume, `/resume` says so and keeps the prompt, instead of opening an empty picker that blocks input. This applies to the in-process TUI too.
    - The session picker lists an unnamed session by the part of its id that differs, not by the `session_` prefix every id shares. This applies to the in-process TUI too.
    - The status bar names the daemon's current session: its name, or else its short id.
    - A question already open when the terminal attaches is shown, and a long session's history reaches the terminal without the daemon cutting it off.
    - Features that belong to the runtime process say they are unavailable while attached: the plugin manager, background task details and sending to an agent job.
  - **`agent-cli`:**
    - `robota --attach` finds the workspace daemon and asks the user to confirm on the terminal, as `robota session attach` does, then attaches.
    - Options that shape a session are refused, because the daemon shapes its session.
    - A terminal attached over the supervised socket can now list, start and switch sessions.
    - A client's command no longer stops or restarts the workspace daemon. `/language`, `/reset`, `/exit` and provider setup or switch keep their saved change, and the client is told to run `robota daemon stop`, then `robota daemon start`.
    - `robota --attach` installs the plain TUI's process guards, so an error the plain TUI survives no longer ends the attached terminal.
    - A client's command no longer stops or restarts any supervised session either; the client is told to run `robota session stop <id>`, and the saved change applies to a new session from `robota session start --background`.
- db35dcd: MCP approvals now outlive the process, and an approval takes effect at once. The configured CLI keeps
  activation decisions in `the configured user data directory` (owner-only) unless the host passes its own
  `mcpApprovalStore`, so an approved server connects at later starts until its definition changes.
  `/mcp approve <server>` now also connects the server in the running session, the way `/mcp reload`
  does, instead of waiting for a restart. A remote server without OAuth therefore connects once
  approved; stdio servers still need a host-supplied authority.
- e8d70ac: A first run finds a provider, instead of a dead end. `robota --serve` (and the daemon it starts) no
  longer refuses when no provider is configured: it starts in setup mode, and the GUI's conversation area
  shows a "Connect a model provider to start" panel with a "Set up provider" button in place of the
  composer. Answering it configures and swaps in the first provider live, with no restart. A startup
  failure now says why — `robota daemon start --json` and the desktop app's fatal screen report the
  child's own reason instead of a generic "readiness channel closed", and the fatal screen gets a Try
  again button. `trust status --json` and the desktop trust dialog list only sources whose state trust
  would actually change, instead of naming one this platform could not determine; the dialog shows one
  sentence and a collapsed Details section. `robota --serve --open` in an untrusted folder now asks at
  the terminal (trust it, start Restricted, or quit) when someone is there to ask, instead of refusing
  outright.
- b96b81a: `--serve --http-port <port>` also serves the agent HTTP API on `127.0.0.1:<port>`, so other
  applications and services can submit a prompt and stream its result over SSE, run a slash command,
  abort and read the conversation without a Robota client library. Requests are admitted by the
  bearer in `PRODUCT_HTTP_TOKEN` (at least 32 characters), which the runtime removes from its
  environment before any command runs; the API binds loopback only and is reached from elsewhere
  through the operator's own proxy. `--http-port` keeps its `mcp serve` meaning.
- 3427887: `--serve --http-port` can serve the agent HTTP API as an OAuth resource server: with `--http-public-url`, `--oauth-issuer`, `--oauth-scopes` and `--oauth-allowed-subjects` (plus optional `--http-host` and `--trusted-proxy`) it may bind a non-loopback address and admits access tokens through the same shared resource-server gate as `mcp serve`. Without them it stays loopback with the `PRODUCT_HTTP_TOKEN` bearer.

  The refusal answer shared by both resource-server carriers (503 for unavailable issuer keys, uncounted; counted challenge otherwise) is now `refuseAccessToken` in `@robota-sdk/agent-transport/node`.
- 7116367: Credentials the runtime holds for itself no longer reach the commands it runs.

  - `agent-cli` — once a workspace's settings are admitted, every variable a provider profile or
    definition names as its credential (`$ENV:` references, and defaults such as `OPENAI_API_KEY`)
    leaves the process environment, so tools, hooks, background shells, a skill's `!` commands and
    the environment an MCP header helper inherits no longer carry it, a hosted worker's broker token
    included (a variable an MCP definition references explicitly still resolves); the provider keeps
    authenticating from the startup snapshot. A user or managed settings layer can let
    commands see one with `"commandEnvAllow": ["NAME"]`; project settings cannot. With the OS sandbox
    on, confined commands can no longer read `settings.json`, `credentials/`, `mcp-credentials/` or
    `remote-host-identity.json` under the user state directory. **Behavior change:** a command that
    relied on inheriting a provider key now needs the opt-in, and a host embedding `startCli` finds
    those variables gone from its own `process.env` afterwards — a later in-process call must pass them
    in its `environment`.
  - `agent-framework` — the settings schema gains `commandEnvAllow`; `checkSettingsDocument` and
    `buildProviderProfilesSnapshot` take an optional environment map to resolve `$ENV:` references
    against instead of the live process environment.
  - `agent-command` — provider startup checks credentials against the host's environment snapshot.
  - `agent-tools` — `OsSandboxClient` takes `hiddenPaths`, always hidden from confined commands and
    not changeable by sandbox settings.
  - `agent-subagent-runner` — a child-process subagent removes its provider credential variable from
    its own environment once its provider is built, unless the start payload says the owner opted it in
    (`keepProviderCredential`).
  - `dag-node-instant-node` — prompt nodes accept an env resolver (`createPromptBackedNodeDefinition`'s
    third argument, `rehydrateInstantNode`'s `resolveEnv`) for their `$ENV:` credential default.
  - `agent-command-workflows` — `/workflows create` and `/workflows run` resolve prompt-node credentials
    from the host's environment snapshot.
- c967c57: `robota acp` runs the agent as an Agent Client Protocol (v1) agent over stdio, so an editor that launches it (Zed, JetBrains and other ACP clients) can create a session, send prompts, see streamed replies and tool calls, approve or reject permission requests, and cancel a turn. Workspace trust, permission rules and the sandbox behave as in the terminal: the editor answers prompts and widens nothing. A folder that is not trusted yet is refused at `session/new` with the `trust` command to run, a working directory other than the one the agent was started in and any editor-supplied MCP servers or extra roots are refused, and a prompt that starts with `/` runs that command.

  New package `@robota-sdk/agent-transport-acp` provides `createAcpTransport`, the ACP `ITransportAdapter` the command uses.

  `@robota-sdk/agent-transport/node` gains `attachStdioCarrier`, the process-input bridge and close observation a stdio protocol carrier shares. `agent-transport-mcp` now uses it for its stdio carrier; its behavior is unchanged.
- e706b43: Live telemetry can name its spans with the OpenTelemetry GenAI semantic conventions. Set
  `PRODUCT_TELEMETRY_SEMCONV` to `gen_ai` to export `invoke_agent`, `chat {model}` (client) and
  `execute_tool {tool}` spans with `gen_ai.*` attributes, keeping Robota-only facts as `agent.*`; or to
  `gen_ai/dup` to emit both attribute sets while dashboards move. The default, `agent`, exports exactly
  the spans it did before. An unknown value, or the setting while neither traces nor metrics are exported,
  refuses startup. Console traces under a GenAI mode print the same projected spans.

  The live prompt trace now carries each tool body's name (the session's tool-body observation includes it
  and the framework's live projection passes a label-safe name through); it reaches spans only under a
  GenAI mode and is never written to session history.
- ccff111: Live telemetry can name its metrics with the OpenTelemetry GenAI semantic conventions. With
  `PRODUCT_TELEMETRY_SEMCONV` set to `gen_ai`, the metrics export the `gen_ai.client.inference.*`
  duration, token-usage and per-call token histograms, `gen_ai.execute_tool.duration` and
  `gen_ai.invoke_agent.*` duration and call counts, and drop only `agent.provider.input_tokens` and
  `agent.provider.output_tokens`, which the GenAI usage counters replace exactly. `gen_ai/dup` exports
  every `agent.*` metric and the GenAI ones. The default, `agent`, exports exactly the metrics it did
  before. Provider- and tool-derived GenAI metrics are exported only when no such child was omitted, and
  usage that was not received is recorded as 0 under the `unknown` modality, as the conventions specify.
  The GenAI metrics carry the requested model as those conventions require, and their inference points
  also take the `agent.provider.id` and `agent.model.id` labels under the same
  `PRODUCT_TELEMETRY_METRIC_ATTRIBUTES` opt-ins as the `agent.*` metrics (the model only in `gen_ai/dup`),
  so a provider split of token totals survives the dropped counters. `PRODUCT_TELEMETRY_SEMCONV` now applies to
  traces and metrics, and is refused only when neither is exported over otlp or console. Console metrics
  print the same projection.

  `@robota-sdk/agent-telemetry-otel` adds `projectLivePromptMetricSamples`, which maps a live prompt trace
  batch onto those GenAI metrics as plain, SDK-free samples with the recommended bucket boundaries, so
  every host names and measures the same facts the same way. Its inference samples keep the label-safe
  `agent.provider.id`, and `agent.model.id` in `gen_ai/dup`, as the provider span does.
- 0d43f37: **An editor can reopen an earlier conversation over ACP and offer the agent's slash commands.**

  `@robota-sdk/agent-transport-acp` sends `available_commands_update` once the editor holds the session
  id — the runtime's commands and the user-invocable skills, each with its argument hint — and again
  after a prompt that changed the list (a plugin reload, a preset). A host can supply `loadSession`;
  the agent then offers `session/load`, checks it exactly like `session/new` (the served directory, no
  editor MCP servers or extra roots, workspace trust), refuses it while a prompt runs, and replays the
  loaded conversation — what was typed, what the agent answered, and each finished tool call, a reused
  call id getting a row of its own — before it answers. The port makes the stored session current in
  the object the transport was attached to, so a host attaches a forwarder such as a session slot.
  The published narrow `IAcpTransportSession` contract remains supported: command listing and history
  display reads are optional capabilities. Loading is offered only with both the host port and the
  history read, so a session cannot be replaced without replaying its conversation.

  `robota acp` supplies the load: the editor may load a stored session of the folder it serves that
  this version can read, and the agent replaces its session with it and shuts the old one down. A load
  is refused while the current session has work in progress, and for a stored session with an active
  goal, a live loop or a schedule that restore would re-arm to fire, which would otherwise run unseen
  by the editor. With `--no-session-persistence` nothing is stored, so loading is not offered.
- 04a6de4: **Reasoning text a provider streams now reaches the editor as an ACP `agent_thought_chunk`, through a new `thinking_delta` session event.**

  `IChatOptions.onThinkingDelta`, `IRunOptions.onThinkingDelta` and `IResumeExecutionOptions.onThinkingDelta`
  (typed `TThinkingDeltaCallback`) carry reasoning text from a provider through the run, and the session
  options (`ISessionOptions.onThinkingDelta`, `ICreateSessionOptions.onThinkingDelta`) hand it to the
  session's owner. `InteractiveSession` emits it as `thinking_delta(delta)`, beside `text_delta`. The
  text is never part of the reply: it is not appended to the conversation, not streamed through
  `onTextDelta`, and the core adds no record of its own for it (no text-delta log entry, no
  `provider_stream_raw_delta`); a provider's own native payload capture and response metadata keep
  what the provider sent, as before. A reasoning delta counts as provider activity for the idle
  timeout whether or not anyone listens to it, so a model that is only thinking is not cut off. The
  existing `thinking(isThinking)` event is unchanged and remains the busy indicator. Where a provider
  sends no reasoning text, nothing is emitted and nothing new is switched on.

  `@robota-sdk/agent-interface-session` is a major change because a new session event name makes an
  exhaustive map over the event names stop compiling until it classifies the event.

  `@robota-sdk/agent-transport-acp` sends each non-empty `thinking_delta` to the editor as an
  `agent_thought_chunk`, in order with the message chunks, so `robota acp` shows the model's reasoning
  in the editor. A turn that streamed only thoughts still shows its result text, because only reply
  text marks a turn as streamed. The WebSocket wire, the HTTP stream, headless stream-json, `query()`
  and the terminal UI do not carry the new event in this change (`@robota-sdk/agent-transport` and
  `@robota-sdk/agent-ui-terminal` classify it as non-surface). A forked skill and an in-process subagent
  pass their reply text up but not their reasoning.

  Two providers already receive reasoning text and now report it. `@robota-sdk/agent-provider-openai`
  passes `response.reasoning_summary_text.delta` events of a streamed Responses call to
  `onThinkingDelta`; the API sends them only when the provider profile asks for a reasoning summary, and
  no request option changed; a summary streamed in several parts, and the summary of a later reasoning
  item, each start on a new paragraph (`\n\n`) so the parts do not run together.
  `@robota-sdk/agent-provider-openai-compatible` reports the text of Gemma's thought channel, which the
  provider already removed from the reply, as it streams across chunk boundaries, with each later
  channel of one reply on a new paragraph; the reply text is unchanged. No other provider reports
  reasoning, and Anthropic thinking is not enabled. A model fallback chain still moves to the next model when only reasoning had streamed.

  The scripted test provider (`@robota-sdk/agent-core/testing`) accepts an optional `thinking` string on
  a turn and delivers it through `onThinkingDelta` before the turn's text; the scripted session harness
  collects `thinking_delta` and now keeps a scripted tool-call turn's `usage`, which it used to drop.
- 68dda38: MCP Apps: a tool's declared view can ride its result to a surface that can host it.

  `agent-mcp` declares the `io.modelcontextprotocol/ui` extension only when the host opts in
  (`IMCPOpenSessionOptions.apps`), on both protocol eras. A tool's `_meta.ui` reference (a `ui://`
  resource and its audience) is kept in discovery and the catalog only when the server declared the
  extension and resources too; a malformed declaration is reported by a fixed reason and the tool is
  still offered without a view, and a tool the server hides from the model is rejected with a reason
  rather than offered. `IMCPSession` gains `readResource` (a general `resources/read`, also on
  `MCPConnectionSupervisor`) and `apps`; a custom `IMCPSession` implementation must add `readResource`.
  After a successful call, `DiscoveredMCPTool` reads the declared resource and, when it is one
  `text/html;profile=mcp-app` document within the size bound, attaches `IToolResult.view`; otherwise the
  text result is unchanged and the omission is reported. The view never enters model context.

  `agent-cli` opts in only for the plain `--serve` host that the desktop app and web GUI drive, not the
  TUI, print runs, `mcp serve` or the ACP agent.
- 4c5148e: ARCH-005 Stage S2 — `configured CLI` is now expressed as an `IProductProfile` and assembled by `assembleProduct`;
  the hand-wired composition root in `agent-cli` is gone.

  - **`@robota-sdk/agent-product`** — provider construction returns IN-KERNEL. `assembleProduct` builds the
    provider from `providerDefinitions` + the shell's already-resolved `providerSettings` vian agent-core's
    pure `createProviderFromConfig`; `provider` is now an OPTIONAL injected override. Both are optional, so a
    Mode A profile can carry only `providerDefinitions`. The fold stays pure and IO-free — every
    settings/env/file read still happens in the shell. Adds `IAssembledProduct.buildRuntimeOptions`, the pure
    overlay `buildRuntime` delegates through, and `IAssembledProduct.providerDefinitions`.
    **Breaking for pre-release consumers:** `IProductProfile.providerDefinitions` is now required and
    `IProductProfile.provider` / `IAssembledProduct.provider` are now optional.
  - **`@robota-sdk/agent-framework`** — a scoped, additive session seam: `agentDefinitions` on
    `TInteractiveSessionOptions` / `ICreateSessionOptions`, composed into the built-in agent tier ahead of
    `BUILT_IN_AGENTS`, so capability-pack subagents actually reach the runtime. Precedence: discovered
    project/user definitions > injected > built-in. `AgentDefinitionLoader` now dedupes within that tier
    (first wins). Absent ⇒ unchanged behavior.
  - **`@robota-sdk/agent-transport` / `@robota-sdk/agent-transport-tui`** — forward the optional
    `agentDefinitions` through the headless and TUI channels so every product surface carries the seam.
  - **`@robota-sdk/agent-cli`** — `configured CLI`'s identity (branding, provider surface, presets,
    `packs: [codingPack]`, base command modules, injected transports/runners/subagent factory) is declared as
    data in a product profile and folded by `assembleProduct`. The coding command modules (`/shell`,
    `/editor`) now come from `pack-coding` rather than the base set, so the pack is load-bearing. What remains
    in the CLI is product-shell only: arg parsing, settings/file IO, terminal notices, first-run/init/
    `--configure`, memory + session-resume UX, and print/serve/TUI mode dispatch.

  End-user `configured CLI` behavior is unchanged in substance — the assembled command-module set, provider surface,
  tool set, subagent roster, and preset resolution all match the pre-change assembly — with one accepted
  cosmetic delta: `/shell` and `/editor` now appear at the END of `/help` output and of the slash-command
  autocomplete popup rather than mid-list, because they arrive from `pack-coding` and both surfaces render in
  module-insertion order. Same commands, same behavior, different position.
- 37af5dc: ARCH-006 + ARCH-007 — the capability-pack TOOL axis reaches parity with the command and subagent axes,
  and `configured CLI` consumes the composition kernel's RUNTIME SEAM instead of only its materials.

  - **`@robota-sdk/agent-framework` (ARCH-006)** — the default tool set is no longer hard-coded.
    `createSession` accepts `defaultTools`, which REPLACES the `createDefaultTools()` tier (`[]` suppresses
    it entirely) — the tool-axis mirror of NEUT-003's `builtInAgents` seam for subagents. The assembled
    list `defaultTools ⊕ additionalTools ⊕ goalTool` is now **deduplicated by tool name, first occurrence
    wins**, the same rule `AgentDefinitionLoader` applies within the subagent built-in tier. So a
    contributed tool with a NEW name is additive, a contributed tool that mirrors a framework default is
    deduped rather than listed twice, and a product can hand its whole tool surface to its capability
    packs. A name collision keeps the framework default and drops the contribution: the default tier is
    built WITH the session context (`cwd` supplies `agent-tools`' working-directory path guard, plus the
    sandbox client and retrieval adapter) and an already-constructed contribution carries none of it, so
    replacement is expressible only through the explicit `defaultTools` seam — never as a side effect of a
    collision. The edit-checkpoint wrap now covers the assembled set, so a pack-contributed `Write`/`Edit`
    is checkpointed too. Option threaded through `ICreateSessionOptions` / `IInitOptions` /
    `IInteractiveSessionStandardOptions`. Absent `defaultTools` and absent a duplicate name, every existing
    path is byte-identical.
  - **`@robota-sdk/agent-product` (ARCH-007)** — `buildRuntimeOptions` no longer overwrites a
    caller-supplied `commandModules`. A shell that has already narrowed the merged `base ⊕ packs` superset
    (as `configured CLI` does with its preset's enabled/disabled delta) keeps that selection; the assembled set is
    overlaid only when the caller left it unset — the same rule `permissionMode` already followed.
  - **`@robota-sdk/agent-cli` (ARCH-007)** — `startCli` now routes through
    `product.buildRuntimeOptions(...)`. The shell resolves its own session inputs and the kernel lays the
    product-owned materials on top: the packs' tools (`additionalTools`), the packs' subagents
    (`agentDefinitions`), and the default preset's permission posture when `--permission-mode` left it
    unset. The hand-threaded `product.subagents` path and the three per-surface
    `args.permissionMode ?? resolvedPreset.permissionMode` expressions are gone — every surface binds to
    the one kernel result.

  End-user `configured CLI` behavior is unchanged: the assembled command-module set, provider surface, tool set,
  subagent roster, preset resolution, and permission posture all match the pre-change assembly.
- 0116a29: ARCH-006 completion — the configured product's capability packs now OWN its tool surface, and `pack-coding` is built by a
  context-bound factory.

  - **`@robota-sdk/pack-coding` (BREAKING)** — the module-level `codingPack` constant is **removed** and
    replaced by `createCodingPack({ cwd, sandboxClient })`, with `cwd` **required**. This is a safety change,
    not a style one: `agent-tools` disarms its working-directory path guard when `cwd` is `undefined`, so a
    pack whose file tools are built with no options contributes an **unsandboxed** `Read`/`Write`/`Edit`.
    That was inert while `agent-framework` always supplied its own context-bound default tier, but ARCH-006
    lets a product hand the whole tool surface to its packs (`defaultTools: []`) — and a context-free pack in
    that position is a real hole. Keeping a zero-option export beside that seam would be a loaded gun, so it
    is gone rather than deprecated. Each call returns fresh instances bound to the supplied context, so two
    products in one process get independently-scoped file tools. Migration: replace `codingPack` with
    `createCodingPack({ cwd: process.cwd() })`.
  - **`@robota-sdk/agent-cli`** — `configured CLI`'s packs are built from the shell's resolved `cwd`
    (`createProductCapabilityPacks({ cwd })`) before command setup, and the runtime seam passes
    `PRODUCT_PACKS_OWN_TOOL_SURFACE` (an empty `defaultTools`) so the framework's `createDefaultTools()` tier
    is REPLACED. Every tool the configured CLI runs now arrives from a capability pack: dropping a pack drops its tools,
    exactly as it already dropped its command modules and subagents.
  - **`@robota-sdk/agent-transport` / `@robota-sdk/agent-transport-tui`** — forward the optional
    `additionalTools` and `defaultTools` through the headless and TUI channels, mirroring the existing
    `agentDefinitions` pass-through, so print, serve and TUI carry an identical tool surface.

  End-user `configured CLI` behavior is unchanged, including the security property: the real binary still answers a
  read outside the working directory with `Access denied: "…" is outside the working directory`.
- 7937c19: Split the `@robota-sdk/agent-provider` monolith into SDK-aligned leaf packages (ARCH-PROVIDER-002 Stage A). The single package that hard-bundled all three vendor SDKs (`@anthropic-ai/sdk`, `openai`, `@google/genai`) is **removed** and replaced by per-vendor leaves, each depending only on `@robota-sdk/agent-core` + its one SDK: `@robota-sdk/agent-provider-anthropic`, `@robota-sdk/agent-provider-openai`, `@robota-sdk/agent-provider-openai-compatible` (DeepSeek/Qwen/Gemma over the shared OpenAI-compatible base), `@robota-sdk/agent-provider-gemini` (+ a `./google` entry), and `@robota-sdk/agent-provider-bytedance` (media/video `IVideoGenerationProvider`). The aggregated `createDefaultProviderDefinitions()` now lives in the new `@robota-sdk/agent-builtin-providers` leaf.

  Migration: replace `@robota-sdk/agent-provider/<vendor>` imports with the corresponding `@robota-sdk/agent-provider-<vendor>` package (`/deepseek`, `/qwen`, `/gemma` → `@robota-sdk/agent-provider-openai-compatible`; `/google` → `@robota-sdk/agent-provider-gemini/google`), and import `createDefaultProviderDefinitions` from `@robota-sdk/agent-builtin-providers`. Consumers now pull only the vendor SDK(s) they actually use.
- 1e3f91a: CMD-004 Phase 2 Stage E (breaking, beta line): the legacy `TCommandEffect` union and
  `ICommandResult.effects` are DELETED. Commands emit the split contract directly —
  `hostActions` (session-executed via `ICommandHostAdapters`; works headless and remote) and
  `uiIntents` (requester-routed `ui_intent` session events with UI-neutral `show-*` names).
  Final carriers for the former notification effects: `session_renamed` and the new
  `history_cleared` are BROADCAST session events (forwarded to every WS surface, folded by the
  TUI transcript/title and the GUI reducer's new `sessionName`/transcript-reset state);
  `session-execution-started` rides `result.data.sessionExecution`; the plugin-registry refresh
  rides `result.data.pluginRegistryReloaded`. A mechanical grep floor
  (`command-effect-grep-floor.test.ts`) keeps `tui-requested`/`TCommandEffect`/`effects:` out of
  every `packages/*/src` production tree.
- 7d9cc66: Preserve an explicitly supplied host tool scheduling policy through session assembly and CLI presentation modes, retaining permission admission and conservative handling of undeclared resources.
- c402d98: Expose a separate product-bound CLI entry and desktop/native host helpers for npm-only consumer applications. Publish the product configuration and browser client contracts needed by those applications.
- 44393be: Add the `/remote-control` enable path (REMOTE-008 Stage B4-2b) — turn on P2P remote control locally, get
  a QR + link, and a paired device co-drives the SAME live session over pairing-gated WebRTC. The command
  is a declarative trigger returning `remote-control-enable-requested`/`-stop-requested` effects (SSOT
  agent-interface-transport) and reads state via a new `ICommandHostAdapters.remoteControl.getStatus()`;
  the TUI dispatches the effects to injected callbacks; all transport construction lives at the agent-cli
  composition root (`WsSignalingClient` + pairing-gated `WebRtcTransport`, relay URL from
  `transports.webrtc.options.relayUrl`, QR/link rendered into history). Fail-closed: no relay configured ⇒
  does nothing; pairing mismatch/timeout ⇒ the session is never exposed. Consumes REMOTE-007 so a paired
  remote owner answers their own permission/ask prompts over the WebRTC channel.
- 9f602df: Add user-supplied TURN fallback for remote control (REMOTE-010 / Stage E1) so P2P works behind symmetric
  NAT / restrictive firewalls. The host reads + validates `transports.webrtc.options.iceServers`/`forceTurn`
  at the agent-cli composition root (a fail-closed validator narrowing the untyped value → `IIceServer[]`;
  `IWebRtcTransportOptions.iceServers` widened to carry TURN `username`/`credential`), and the browser reads a
  validated `ice`/`forceTurn` pairing-URL query param (fail-closed decoder for the attacker-influenceable value;
  `forceTurn` → `iceTransportPolicy: 'relay'`) — both threaded into their `RTCPeerConnection`. `forceTurn` without
  a TURN server fails closed (else ICE gathers no candidates and silently never connects). Absent ICE config ⇒
  host-candidate-only, unchanged.

  (Bump target corrected during REL-023 triage: `@robota-sdk/agent-web-ui` was dissolved by GUI-006 (#1141, 2026-07-12) before this work was ever published; the browser-side ICE/`forceTurn` handling described here now lives in `@robota-sdk/agent-transport-webrtc-web`.)
- cbee54e: Surface unmatched preset command-module names instead of silently dropping them (INFRA-032). A preset `enabledCommandModules`/`disabledCommandModules` entry that matches no built command module — a short form like `"editor"` instead of `agent-command-editor`, or a typo — is now reported as a non-fatal notice on both the startup `--preset` path (CLI terminal) and the in-session `/preset` path (command result). Detection lives once in agent-framework's new pure `findUnknownModuleNames`, and agent-command's duplicate module filter now delegates to the framework's `selectCommandModules`; `createDefaultCommandModules` returns `{ modules, unknownModuleNames }`.

### Patch Changes

- d61e159: The session protocol gains a read-only `observe` role.

  - `createSessionMessageHandler({ role: 'observe' })` follows the session's conversation, streaming,
    tool, background, usage and workspace events and answers reads of this session. The default role
    stays `drive`, which is unchanged.
  - An observer never subscribes to `permission_request` or `ask_request`. A session with only observers
    attached therefore still denies a permission and cancels a question at once instead of waiting for a
    surface that may not answer. Observers still see `prompt_resolved`.
  - An observer cannot submit, run commands, abort, cancel the queue, control background tasks, answer
    prompts, or read personal or other sessions' usage reports. Each such message is answered with a
    `protocol_error` and changes nothing. Only an explicit list of reads is accepted, so a message type
    added later is refused to observers until it is classified.
  - `ATTACHED_SURFACE_MAX_PENDING_BYTES` (1 MiB) is the backpressure budget a carrier passes to
    `createOutboundDelivery` for a terminal attached on the same host. A reader that falls that far
    behind is cut off and reported to the carrier, and other surfaces keep streaming. No carrier uses it
    yet.
  - `agent-cli`: a supervised session's control endpoint no longer includes its generation in a
    refusal to a caller that did not present it.
- 8625a14: Supervised session control is bound to one process start.

  - Each supervised session start writes a fresh random generation into its private registration. Its
    control endpoint echoes that generation in every reply and refuses any request that carries a
    different one, or none.
  - `session view` keeps the generation each row was verified with. Stop and linked-PR opening send it,
    so a session that restarted under the same id since the row was shown is refused instead of acted
    on. A stop confirmation also refuses when the row's generation changed while it was open.
  - `session stop`, `rename`, `link-pr` and `unlink-pr` read the generation at request time and the
    session itself checks it, closing the window between the liveness check and the action.
  - A registration without a generation (written by an earlier version) is listed but never
    controllable; restart that session to control it again.
  - The generation is never printed by `session list` in text or JSON.
- 997f2fb: A revoked or closed external-event grant checks the token before it answers, so only a caller holding a valid
  token for that grant learns it was revoked; anyone else gets exactly the refusal a live grant gives. The TUI keeps
  revoked grants open-and-revoked on each session it binds so their tokens are still checked. The per-grant counters
  now also count the refusals the HTTP endpoint decides itself (a missing token, an oversize body).
- 1698be4: A child-process subagent can no longer send the parent's provider credential to a different
  endpoint.

  - **Before spawning a child**, the parent compares every environment variable that decides where
    the provider connects or which credential it sends. If the child's environment differs, the job
    is refused before the credential leaves the parent. The error names the variable, never its
    value. The variables compared are:
    - the proxy and TLS variables;
    - the variables the provider's SDK reads, such as `OPENAI_BASE_URL`, `ANTHROPIC_AUTH_TOKEN` and
      the Vertex settings;
    - the credential's own variable.
  - **The child** repeats the check before it builds its provider. It builds that provider from the
    parent's effective connection exactly: it no longer fills in a base URL, options or a default
    credential from its own registry, and a credential reference that resolves to nothing is refused.
  - **Where the effective connection comes from:** the parent applies its own definition defaults
    (base URL, options). `profileName` is sent only when it names the connection actually sent.
  - **New contracts:**
    - `IProviderDefinition.destinationEnvironment`, declared by every built-in provider.
    - `createProviderFromExactProfile`, `connectionEnvironmentNames`,
      `findConnectionEnvironmentDivergence`, `sealConnectionEnvironment`,
      `verifyConnectionEnvironment` and `TRANSPORT_ENVIRONMENT`.
    - The start payload's `connectionCheck`.
    - The child-process runner's `providerDefinitions` option, now required: a provider with no
      definition there is refused, because its connection cannot be checked.
- 2711ec6: One broken skill or agent file no longer stops the session.

  Skill, command and agent definitions are shared with other hosts through `.claude`, and those hosts
  define fields of their own. The frontmatter decoder now validates only the fields the configured CLI owns and
  ignores the rest (nested `metadata` entries included); a malformed value of an owned field is still
  refused. A refused file is skipped with a single warning and still claims its name, so a
  lower-priority definition cannot stand in for it. An empty `argument-hint` reads as no hint. When
  initialization does fail, the session reports the cause to readiness probes instead of "not
  initialized", so the terminal shows the reason at once rather than a 15-second timeout.

  The terminal also stops printing type names for message-less telemetry records, keeps its own notices
  in place across a history sync so the following answer is not skipped, and CLI diagnostics print
  their context instead of `[object Object]`, through the console so Ink renders them above the frame.
- 02b7452: A reply to a peer session is decided by the permission system like any call that sends something
  off this machine, and it goes only to the sender that was admitted.

  - `agent-core` — a tool declaring `repliesToPeer` is still refused outside a peer turn; inside one it
    is decided by the ordinary steps: deny, ask and allow rules, then the mode. It declares no risk
    class, so it asks by default, is refused in plan mode and proceeds under bypass. `IPeerTurnAuthority`
    no longer has `toolUsed`.
  - `agent-session` — an "always allow" answer to the reply is remembered and answers later replies,
    as for any tool; other asks in a peer turn still need a fresh approval each time.
  - `agent-framework` — `peer_reply` asks the operator by default, showing the full text and the peer
    it goes to; `permissions.allow`/`deny` rules naming `peer_reply` apply. `PeerMessageIngress`
    refuses a message whose origin names a sender other than the admitted one, or whose admission names
    no sender, and submits the turn with the admitted identity.
  - `agent-cli` — a local peer message is taken as coming from the session it names only when that
    session confirms, at its own socket, that it is sending exactly that message to this receiver.
    The reply target, the driver id and the operator's notices come from the confirmed sender. A
    session on an earlier version cannot confirm, so its messages are refused; both sessions need this
    version to message each other.
- e689c8e: Follow-ups to connection approval and `/handoff`.

  - `agent-transport-webrtc-web` — the browser remote client says `Waiting for the host to approve this connection…`
    (`awaiting-approval`) after pairing, and `Connected` only once the host's session answers. A host that closes the
    channel instead is shown as `refused` and is not retried, since a retry would only ask the operator again; a
    first connection lost before the host answered is `failed`. Reconnect attempts count until the host admits a
    connection, so a link that keeps dropping while approval is pending gives up instead of asking again and again.
  - `agent-core`, `agent-session`, `agent-framework` — a turn that did not come from the operator stores its
    `turnSource` (`peer`, `external`, `agent-wakeup`) beside `driverId` on the user message and in the display
    history (`IRunOptions.turnSource`), so a session handed off keeps where each turn came from.
  - `agent-cli` — a `/handoff` resent after a lost confirmation reports what stays behind as it is now, not as it was
    at the first attempt, and after refusing to resend a session that changed, the hand-off status shows that refusal
    instead of the earlier lost confirmation.
- 6e4c6ee: Device mesh discovery holds up better against endpoints and peers that misbehave.

  - A direct path's admission deadline starts only from a `hello`, `offer` or `answer`, so ICE candidates
    that trail an admitted connection no longer set a working path aside.
  - An endpoint or signaling carrier that keeps failing is set aside for longer each time it fails
    again, until a connection over it is admitted.
  - An mDNS lookup keeps listening briefly after the first matching answer, so a faster answer from
    another host cannot hide the peer's own.
  - The device lists read from public records are bounded per paired device, each device's newest
    before any device's next, and the chunks of one list carry a shared version, so a read that finds
    chunks of two versions yields no list. Records written before this change are not read as lists.
  - CLI processes that share `the configured user data directory` apply each change to the file as it
    is on disk, so one process no longer overwrites what another learned.
- 4241fc5: Device mesh follow-ups.

  - A device with no identity is pointed to `/devices add` on one of the user's devices and `/devices join`
    here, as well as to `/devices init`. The message says that `init` is for the first device only,
    because it creates a separate identity that can never link to the user's other devices. The `/devices`
    description and the `init` subcommand say the same.
  - An identity created mid-session (`/devices init`, or a successful `/devices join`) opens the mesh
    without a restart when `transports.mesh.enabled` is on.
  - If a session stalls for longer than the mesh lock's stale window (for example while the machine
    sleeps), another session can take the mesh over. The stalled session now notices this on its next
    lock refresh, closes its own mesh, and says why. Two sessions no longer run it together.
    `holdExclusiveFileLock` has a new `onLost` option for this.
  - `/peers` and `/handoff` still list and reach linked mesh devices when local same-host peer discovery
    fails. `/peers` says why sessions on this host are not listed. `ICommandLocalPeersAdapter` has a new
    optional `localDiscoveryOff` field for this.
  - `agent-transport-webrtc`: when lists become newer on a node (reissued, revoked, or adopted from a
    peer), the node sends them over every admitted connection instead of waiting for the next handshake.
    Reissues, revocations and enrolments in the CLI take effect this way at once. A receiver adopts a
    pushed list only if it is newer, issued by this user's signing key, and verifies. The push does not
    depend on the peer's capabilities, and it never reaches the application's message handlers.
- 05d5391: The embedded TURN relay says why it cannot listen — the port is taken, the host is not an address of
  this machine, or the port needs privileges — and keeps the bind error as `cause`; the CLI names the
  relay setting that cause asks you to change. Mesh options are no longer checked while
  `transports.mesh.enabled` is off, so a mistake in them does not report that the mesh could not start.
- bbe9689: On a host that cannot prove a project write stays inside the project (every platform but Linux), a
  trusted workspace no longer composes project memory, whose every save would be refused there. Memory
  is shared through the repository, so it is not moved to a per-user store: turning it on prints once
  that it stays off and why, and the run continues instead of failing on the first capture. Linux is
  unchanged.
- 9721162: A trusted workspace saves its sessions on macOS and other hosts without Linux's project-write guarantee.

  - **`agent-framework`:** `supportsWorkspaceProjectMutation(platform?)` tells a host in advance whether project writes can be proven to stay under the trusted root. The project writer uses the same answer, so the two cannot disagree.
  - **`agent-cli`:**
    - Where project writes cannot be proven safe, a trusted workspace keeps its sessions in the user session store (`the configured user data directory`). They are listed for that workspace by their working directory, so `/resume`, the sessions sidebar, `--continue` and `robota session list` find them. Nothing is written under the project root.
    - Before this, every save in a trusted git workspace on macOS was refused, and those surfaces listed nothing.
    - Linux keeps trusted sessions in the project, as before.
    - `robota session list`, `robota usage` and `robota session analyze` report such sessions as user sessions, never as project sessions.
- 57280bf: Every published package now declares `"engines": { "node": ">=22.12.0" }`. Before, 27 of the 38
  packages declared no floor (`agent-core`, `agent-tools` and every provider among them),
  `agent-session` and `agent-file-authority` declared `>=20.19.0`, and the other nine declared
  `>=22.0.0`, so a consumer on Node 20 saw at most a warning from a transitive dependency.

  Why 22.12: `agent-cli` and `agent-ui-terminal` need Node 22 through `ink` 7, and the CommonJS entries
  of `agent-tools` and its dependents, `agent-transport`/`node` and its dependents, and
  `agent-ui-terminal` `require()` ESM-only dependencies (`p-limit`, `jose`, `chalk`), which Node 22
  supports unflagged only from 22.12. `engines` is advisory unless the consumer enables `engine-strict`.

  No code changes: `tsdown` now reads `node22.12.0` as its build target from the field.
- 1efb124: `@robota-sdk/agent-cli` and `@robota-sdk/agent-ui-terminal` are now ESM-only. Their CommonJS entry
  could never load: it pulls in Ink, whose `yoga-layout` dependency starts with a top-level `await`, so
  `require()` failed on every Node version with `ERR_REQUIRE_ASYNC_MODULE`. The packages no longer
  declare a `require` condition or ship `index.cjs`/`index.d.cts`, so `require()` now fails at resolution
  with `ERR_PACKAGE_PATH_NOT_EXPORTED`. Load them with `import` or `import()`, which is unchanged. The
  configured CLI executable is unaffected.
- 18c0d5c: Every published package now exports `./package.json`, so `require('<package>/package.json')` and
  `import('<package>/package.json', { with: { type: 'json' } })` work instead of failing with
  `ERR_PACKAGE_PATH_NOT_EXPORTED`, and each tarball now ships the package's `CHANGELOG.md`.
- caaab20: `/rewind` works again. Every session the CLI builds for a trusted workspace captures edit
  checkpoints; before, none did, and `/rewind` failed everywhere with "Edit checkpoints require
  project authority."

  - `agent-cli` (patch): a trusted workspace composes an edit checkpoint store for the terminal UI, a
    print run, a served runtime and each session a daemon keeps live. Every session gets its own
    store, pooled or switched to in the terminal UI, since two can run turns at the same time. On a host that cannot prove a project write
    stays inside the project (every platform but Linux), none is composed: a checkpoint could be
    neither saved nor restored there.
  - `agent-command` (patch): where a session has no checkpoints, `/rewind` says why: a restricted
    workspace is told to run `robota trust --yes` and restart the configured CLI, and a host that cannot write
    the project safely says so. `/rewind list` reports this as a failed command instead of throwing.
  - `agent-framework` (minor): a checkpoint operation on a session without a store throws
    `EditCheckpointsUnavailableError`, whose `reason` is `host-cannot-write-project`,
    `restricted-workspace` or `no-checkpoint-store`. It is a `WorkspaceAuthorityRequiredError`, as
    before, named `EditCheckpointsUnavailableError`. `HeadlessInteractionChannel` takes an
    `editCheckpointStore` option.
  - `agent-ui-terminal` (minor): `renderApp` takes `createEditCheckpointStore` in place of
    `editCheckpointStore`, and builds each session its own store, since a session switch can build the
    next session before the old one's turn ends. `TuiInteractionChannel` keeps `editCheckpointStore`:
    a channel runs one session.
- 227ff3a: The GUI session surface (desktop app, `robota --serve --open`) is redesigned as a calm desktop app: readable
  type in a bundled Pretendard, monospace only for code and paths, surfaces separated by tone instead of
  outlines, and light and dark themes that follow the system. Agent replies read as prose, your messages sit
  in bubbles, tool calls are single quiet lines, and the composer carries the model, mode and effort. The
  permission prompt now shows what the tool was asked to run, and the title bar names the current session.
- f01868f: `sandbox.autoAllowBashIfSandboxed` takes effect. The CLI confined shell commands in the OS sandbox,
  but no session learned about the sandbox, so a confined command still asked for approval in the
  terminal UI, a served runtime and MCP serve, and a print run with no one to approve it refused it.

  - `agent-cli` (patch): a served session, and each session a daemon keeps live, receives the sandbox
    the shell tools run under.
  - `agent-framework` (minor): `HeadlessInteractionChannel` takes a `sandboxClient` option and hands it
    to the session.
  - `agent-ui-terminal` (minor): `renderApp` and `TuiInteractionChannel` take a `sandboxClient` option
    and hand it to each session they build.
- e8779c9: A subagent consults the sandbox its shell tools run under, as its parent does. With
  `autoAllowBashIfSandboxed` on, a confined command the subagent's gate leaves to the mode now runs
  without a prompt. Before, a `context: fork` skill asked for approval, and a print run refused it.
  An Agent-tool subagent in `auto` mode sent a command allowed by a broad rule like `Bash(npm *)` to
  its classifier instead. A background policy's ceiling is still checked first: nothing outside it
  runs.

  - `agent-framework` (minor): `createSubagentSession` takes a `commandSandbox` option. The fork and the
    in-process runner derive it from the parent's sandbox, the instance their inherited tools run
    under. `sandboxApprovalFor` is exported.
  - `agent-subagent-runner` (minor): `ISubagentWorkerComposition` takes an optional `createSandbox`. The
    worker builds that sandbox once and hands the same instance to `createTools` and to the session.
  - `agent-cli` (patch): the configured product's worker composition builds the OS sandbox through `createSandbox`, so
    a child-process subagent approves what its parent approves.
- f8a8a4d: The GUI surface's design now applies inside an `agent-ui` scope that each of its root components opens,
  so an app with design tokens of its own can embed the surface without either overriding the other. Such
  an app imports `@robota-sdk/agent-ui-web/styles/surface.css` into its Tailwind entry; a page that is only
  the surface keeps importing `styles/theme.css` and puts `agent-ui` on its `<html>`. `ProductMark` and
  `ProductWordmark` are exported. The browser remote client (`RemoteClient`) follows the same design, with
  its pairing states centred on the page.
- 122e82b: A child-process subagent confines and approves commands with its parent's sandbox settings as they
  stand when it starts. Before, it read its root's settings files, so a `/sandbox` change made in the
  session did not reach it. `/sandbox` changes the live sandbox and only the user settings file, which
  project settings outrank. A worktree child also missed the parent's untracked local settings.

  - `agent-subagent-runner` (minor): the runner factory takes `parentSandboxSettings`, read at each
    spawn. The start payload carries it, the IPC guard checks it is a record, and the worker hands it to
    `createSandbox` as `parentSettings`.
  - `agent-cli` (patch): the configured CLI sends its live sandbox's settings, and a child builds its sandbox from
    them. It refuses settings it cannot read rather than falling back to the files.
- 0368058: A running child-process subagent follows a `/sandbox` change made in its parent session. Before, it
  kept the settings it started with until it ended, so a long-running `auto`-mode subagent went on
  auto-approving confined commands after the user turned auto-allow off.

  - `agent-tools` (minor): `OsSandboxClient.watchSettings(watcher)` reports each `configure`, until
    its returned function is called.
  - `agent-subagent-runner` (minor): the runner factory takes `watchParentSandboxSettings`, and
    forwards each change to every running child as a `sandbox_settings` message. It watches before
    reading the start payload, so no change is lost while a child starts, and stops when the child
    exits or fails to start. A composed sandbox may define `applyParentSettings`. The worker applies
    each change through it. On settings it cannot take, it aborts the run, lets a running command
    finish, and ends the run with that error.
  - `agent-cli` (patch): the configured CLI watches its live sandbox, and a child applies each change to the
    instance its tools and approval read.
- 5a0ee96: Workspace trust no longer drops on its own. A grant was keyed by the repository config file and the
  volume's device number, so `git push -u`, a branch rename or delete, `git remote add`, or macOS
  renumbering a volume left a trusted workspace untrusted. Where the filesystem records a birth time
  (APFS, ext4, NTFS, …), the key is now the git directory's own inode and birth time, which hold through
  all of these while a repository recreated at the same path still does not inherit the grant; elsewhere
  the stricter config-based key stays. Granting or revoking also retires a trusted record left for the
  same worktree under an earlier key, so it no longer counts as a second trusted repository; it is
  marked revoked rather than deleted, so a repository that returns to that path never regains a
  generation an approval (such as a project MCP server's) was recorded against.

  Grants made before this change are keyed the old way: run `robota trust --yes` once more in each
  workspace. A workspace revoked before shows as untrusted until it is trusted or revoked again.
- 7e87bb2: A front end with a person in front can ask about an untrusted folder instead of being refused.
  `robota trust status --json` reports the folder's trust state, whether a person can be asked, and
  what trust would load. `robota daemon start --restricted-workspace` starts the daemon Restricted in a
  folder that is not trusted yet, the choice that person made. A daemon reports whether it runs
  Restricted: a Restricted start never reuses one with the project's configuration, and a plain start
  in a folder trusted since never reuses a Restricted one; both refuse and name `robota daemon stop`. `pnpm gui:dev` asks at its terminal: trust the folder, start
  Restricted, or quit.
- 4f35721: Starting a session from `robota session view` in a folder that is not trusted asks what to do
  instead of failing. The question names the folder and lists what trust would load. The choices are
  `y` to trust the folder and start, `r` to start it Restricted, and `n` to cancel. A Restricted answer
  holds even if the folder was trusted meanwhile. Before, the view showed only "Start failed".

  - `agent-cli` (patch):
    - A background session started Restricted runs with `--restricted-workspace`.
    - A headless start that asked to run Restricted is no longer refused for want of trust, the same
      as `--safe-mode`.
  - `agent-ui-terminal` (minor): the session view takes `startTrustQuestion`, which returns the
    folder and what trust would load (`ISupervisedStartTrustQuestion`). `onStart` receives the person's
    choice (`TSupervisedStartTrustChoice`).
- 4ee9596: Starting a new TUI session in an untrusted repository asks whether to trust the folder. Before, the
  TUI started Restricted without saying so, and the project's settings, hooks, skills and MCP servers
  were silently missing. The question comes before anything from the project is loaded and lists what
  trust would load. A yes records the grant and starts normally. A no starts Restricted and asks again
  next time. If the grant cannot be recorded, it says so and starts Restricted.

  It is not asked:

  - when resuming or continuing a session, which stays in the store it was saved in;
  - for setup commands (`init`, `--configure`, `--configure-provider`, `--set-current`);
  - with `--safe-mode`, or after a `/cd` into a Restricted folder;
  - without a terminal;
  - in a directory outside Git.
- 193a0bc: `${CLAUDE_SKILL_DIR}` in a skill expands to the absolute folder its `SKILL.md` is in; it used to expand to an empty string. A skill's `` !`command` `` gets `CLAUDE_SKILL_DIR` and `CLAUDE_SESSION_ID` in its environment, so the shell expands them there too (`TShellExecFn` takes an optional `env`). Skills from host folders and a trusted project carry the folder, and bundle-plugin skills and commands record theirs. `ICommand` gains `skillDirectory`, and `IContributionSource` an optional `locate()` that names the absolute path of a root-relative one.
- 12a5b15: CLI fixes from the docs-refresh findings (#3275):

  - `robota trust revoke` exits 0 when the revoke succeeds.
  - `robota <subcommand> --help` prints that subcommand's help instead of running it, refusing an unknown option, or starting the terminal UI; commands with fuller help of their own (`usage`, `session list|view|attach`) keep printing it, and `robota mcp serve --help` prints to stdout.
  - `robota --help` lists every option the parser accepts (`--goal`, `--goal-max-iterations`, `--provider`, `--set-current`, `--type`, `--base-url`, `--api-key`, `--api-key-env`, `--settings-scope`, `--session-log`, `--serve`, `--restricted-workspace`, `--disable-update-check`), `--effort` lists `none` and `minimal`, and `--bare` is described as what it does: print mode without instruction files or plugins.
  - `robota session start --background --restricted-workspace` starts a background session Restricted, as the headless trust refusal already suggested.
  - `robota "prompt"` opens the terminal UI with the prompt typed in, not yet sent.
- 3cfd5b9: Words after `--` are the prompt, never a subcommand or a flag. `robota -p -- init` used to run `robota init` (and `eval`, `user-local` or `mcp` likewise ran or refused as those commands), and a prompt spelling `--attach`, `--safe-mode` or `--restricted-workspace` acted as that flag; now each is sent to the model as text. A subcommand or flag given before `--` works as before.
- 4cee6fb: Report unsupported MCP transports at startup and reload instead of silently skipping them,
  and distinguish plugin MCP declaration inspection from a runtime connection.
- 3ab2eca: - External presets accept every permission mode a session does, `auto` included; `auto` used to fail validation.
  - `createDagFramework({ ports: { costMeta } })` wires cost-metadata management; without it cost operations still report that they are unsupported.
  - `startCli()` runs the subagent worker when a subagent starts the embedder's entry script again, as the product executable already did; an embedded CLI used to start a second CLI there.
  - The provider `executor` option docs no longer import a `RemoteExecutor` that does not exist, and `IRemoteExecutorConfig` is marked deprecated: nothing implements a remote executor.
- 29486da: A lost connection no longer drops a typed message or takes the person out of their session. While the
  transport is not `connected`, the composer keeps its draft and Send explains why it cannot submit
  ("Not connected"). A banner above the conversation — never a full-screen replacement — says "Connection
  lost. Reconnecting…" while retries continue, and once they give up either offers a working Reconnect
  (a host that can restart the runtime) or says how to reopen the page (a browser served by
  `robota --serve --open`). A desktop Reconnect remembers the session the person was in and returns to it
  once the restart's reload reconnects.
- 66af868: Restore portable default startup for generated Robota artifacts while preserving explicit product selection and immutable identity. Keep shared product configuration internal because existing SDK and CLI artifacts bundle its implementation and types.
- 2c612ba: Release the migrated Robota product with its public SDK namespace, robota command, compatible SDK exports, internal product configuration, and verified CLI startup and delivery corrections.
- ca44ac6: HTTP clients can now receive and answer permission and ask prompts. `POST /submit` with `receivePrompts: true` streams `permission_request`, `ask_request` and `prompt_resolved`. `GET /prompts` lists the prompts still open, so a client that attaches later can see them, and `POST /prompts/:id` answers one; an id that is not open returns 404, and an answer the session did not take returns 409. Clients that omit `receivePrompts` see no change. `IHttpTransportSession` now also requires `resolvePermission` and `resolveAsk`, which `InteractiveSession` already implements. The `--serve --http-port` API gains these routes as well.
- 5bb675a: Provider commands check a profile's `$ENV:` or default credential against the host's environment snapshot, so `/provider switch`, `/provider test`, `/provider add`, `/provider edit` and a cross-profile `/model` keep working while the runtime withholds its own credentials from `process.env`.

  - `IProviderCommandModuleOptions` takes an optional `env`, and `createDefaultCommandModules` takes `providerEnvironment`. The CLI passes its startup snapshot.
  - The git that isolated subagents run, and so the repository's hooks, now get the command environment instead of the full snapshot.
- 09e7e21: **An MCP server's form-mode elicitation during a tool call becomes a Robota ask prompt.**

  `@robota-sdk/agent-mcp` opens a session with `elicitation: true` to declare form-mode elicitation and
  answer it: a request the server raises while a tool call is in flight (a server→client
  `elicitation/create` on the legacy era, an `input_required` round on 2026-07-28) is put to a person
  through that call's ask port (`IMCPToolCallOptions.ask`, which the discovered tool fills from
  `IToolExecutionContext.ask`) as one question titled with the configured server id and carrying the
  server's message as one bounded line, with Respond and Decline, then one question per field
  (choices, multi-select, yes/no, or free text validated against the field and re-asked once). The
  answer continues the same call; the re-sent `tools/call` that carries it is the protocol's
  continuation, not a replay, and a prompt is withdrawn when its call ends (an abort, or the call's
  own timeout) — when the last in-flight call to that server ends, if there are several, since a
  request names none of them. A request outside an in-flight call, or during a call that has no ask port, is
  declined; a dismissal, a failing port or a second rejected answer cancels; a field named like a
  credential is shown unmasked with a warning. URL mode is not offered. Without the opt-in nothing
  changes: no capability is declared and an `input_required` result still closes the carrier. An
  embedded request of another kind (sampling, roots) or more rounds than the client allows closes the
  carrier as `input_required` does; an embedded elicitation the client refuses on its face (URL mode,
  a malformed form) fails the call and leaves the carrier open.

  `@robota-sdk/agent-cli` turns the opt-in on for the interactive terminal and the serve host driven by
  the desktop app or the web GUI, which show the prompt, and leaves it off for print mode and for the
  two serve-runtime hosts with no prompt surface, `mcp serve` and the ACP editor agent.

  `@robota-sdk/agent-ui-web` renders an ask with `maxSelect` above 1 as a multi-select: options toggle
  (click or 1–9), Submit answers with the ticked values once `minSelect` is met, and a toggle beyond
  `maxSelect` is ignored, as in the terminal.
- 60f3965: **`robota mcp serve --ask-client` puts a caller's permission and ask prompts to the calling MCP client through elicitation instead of failing them.**

  `@robota-sdk/agent-transport-mcp`: `createMcpTransport`, `createMcpHttpHost`,
  `createMcpRemoteHttpHost` and `createAgentMcpServer` take `askClient`. Off by default, every prompt
  is a tool error as before. On, and when the client declared form-mode elicitation, a permission or
  ask prompt raised by that client's own call is put to it: a permission offers allow once or deny
  only, never a remembered grant; an ask becomes a form (choice, multiple choice, free text); a masked
  ask is never sent; deny, decline, cancel, a client error or an answer naming nothing offered keeps
  today's outcome. stdio asks during the call. The HTTP hosts keep no session state, so they ask only
  a client on the 2026-07-28 revision, through input-required rounds whose `requestState` is a
  single-use random token naming one parked call; a 2025-era HTTP client keeps the tool error.
  A call listens for prompts only while its own work drives the session, so a submission waiting
  in the queue never holds another caller's prompt that it cannot answer.
  Breaking for hand-written sessions: `IMcpTransportSession` now also requires `ISessionEvents`
  (`on`/`off`), `ISessionPromptResolution` (`resolvePermission`/`resolveAsk`) and
  `ISessionDriverAttribution` (`getActiveDriverId`), which `InteractiveSession` and the published
  test double already implement.

  `@robota-sdk/agent-interface-session` / `@robota-sdk/agent-session` / `@robota-sdk/agent-framework`:
  `ISessionRuntimeTools.invokeRuntimeTool` (and `Session.invokeRuntimeTool`) accept
  `options.permissionInteraction` and `options.driverId`. A direct call still denies a decision that
  would need a person, and finds no one to ask a question, unless its caller passes
  `permissionInteraction: 'interactive'`; then it asks the session's permission handler and its
  tools get the session's ask port. `InteractiveSession` makes `driverId` the active driver while
  the direct call runs, so a prompt the call raises carries it as `requesterDriverId`. With
  `askClient` on, an MCP call runs under its own `mcp:<n>` driver id; a submission made that way is
  attributed to it rather than to the owner.

  `@robota-sdk/agent-transport`: exports `permissionSummaryArgument`, the argument a person recognises
  a tool call by (`filePath` for the built-in file tools), for every transport that puts a permission
  request to a person in its own wire form.

  `@robota-sdk/agent-cli`: `mcp serve --ask-client` turns this on for whichever carrier the run serves.
- 8ee9265: Publish the generic organization canonical JSON and resource budget contracts. Move the operator-owned authority implementation behind a private host package; the CLI continues to bundle its hosted behavior.
- 80cc46a: The E2B hosted executor passes `--` before the mode when it sets private permissions on restored conversation files and their directory, so the commands also run on BSD/macOS `chmod`.
- 26baaa9: **`@robota-sdk/agent-mcp` opens every MCP session through one `@modelcontextprotocol/client` 2.x client, for both protocol eras.**

  Legacy negotiation stays the default; `protocolVersion: '2026-07-28'` pins the same client to the
  modern era and never falls back to the legacy handshake. The hand-written stateless framing is gone,
  and so is the package's dependency on the `@modelcontextprotocol/sdk` 1.x runtime: the client and its
  schema package (`@modelcontextprotocol/client`, `@modelcontextprotocol/core`) are now the package's
  dependencies, and the 1.x SDK remains only as a test dependency for legacy-era fixture servers. The
  guarantees are unchanged and still tested: an unsupported result (`input_required`, an unknown result
  type) closes the carrier and is never replayed (no client input is offered, so the SDK's automatic
  input round stays off), and the receive bound, redirect refusal, pinned sockets, authenticated retry,
  trace propagation and stdio authority live in the package's own transport and fetch wrappers as before.

  Two behaviors change on the pinned 2026-07-28 era, both following the official client:

  - A result that omits `resultType` is refused (`invalid-tool-result` for a tool call) instead of being
    treated as complete. The tolerance served peers that predate the discriminator, which legacy
    negotiation serves.
  - An invalid freshness hint on `server/discover` (`ttlMs` negative or fractional, `cacheScope` unknown)
    is read as the safest value (`ttlMs` 0, `cacheScope` private) instead of rejecting the server. List
    pages and resource reads with an invalid hint are still refused.
  - An `input_required` result that carries neither `inputRequests` nor `requestState` is refused as
    `invalid-tool-result` rather than reported as `input_required`; either way the carrier closes and
    nothing is replayed.

  Against a real 2026-07-28 host the pinned path now also sends the body-derived request headers the
  revision requires (`Mcp-Method`, `Mcp-Name`), which the hand-written framing did not; a headers helper
  may no longer set either, as it already could not set the other headers the transport owns. A pinned
  server that answers the discovery probe with a non-protocol HTTP error (a 404 page) is reported as a
  failed startup carrying that status, not as a server lacking the revision. On the legacy era
  `structuredContent` is still checked against the tool's declared `outputSchema`: the schema the latest
  discovery saw travels with each call, since the SDK's own source for it is the aggregating `listTools`
  cache that per-page discovery never fills.

  `@robota-sdk/agent-cli` adds `@modelcontextprotocol/client` and `@modelcontextprotocol/core` to its
  external `dependencies`, and with them `@modelcontextprotocol/server` and `@modelcontextprotocol/node`,
  which its bundled MCP serve path already imported but the bundle inlined: with `core` external, the
  server must resolve the one `core` it pins. It keeps the 1.x SDK, which
  `@robota-sdk/agent-transport-mcp`'s stdio server still uses, and its import-boundary test now names
  every `@modelcontextprotocol` package.
- b4c2572: **`@robota-sdk/agent-transport-mcp` serves stdio from `@modelcontextprotocol/server` 2.x, and the 1.x `@modelcontextprotocol/sdk` leaves the repository's runtime dependencies.**

  The stdio server (`createAgentMcpServer`, `createMcpTransport`) now builds on the same v2 server
  package the HTTP hosts already use, through its `/stdio` carrier; the catalog is validated with the
  SDK's own `Tool` validator, so the HTTP hosts no longer re-serialize it at the SDK boundary. Client-
  visible behavior is unchanged: the same tools, submission extension, admission, turn correlation and
  error results, negotiated through the legacy `initialize` handshake as before. `createAgentMcpServer`
  returns the v2 `Server` type; a consumer wiring its own carrier imports `StdioServerTransport` from
  `@modelcontextprotocol/server/stdio`. The stdio connection is stateful, so the server can send
  server-to-client requests such as `elicitInput` to a client that declares the capability (tested).
  Two carrier details follow the v2 stdio transport: a single frame over 10 MiB now fails the stdio
  carrier instead of being buffered without bound (the HTTP carriers already cap a body at 1 MiB), and
  a line that is not JSON is skipped instead of failing the carrier. A malformed `tools/call` request
  or result is answered with the SDK's invalid-params error, and an invalid catalog entry is reported
  as `Invalid MCP tool: <path>: <reason>` instead of the 1.x validator's own text.

  `@robota-sdk/agent-cli` drops `@modelcontextprotocol/sdk` from its external `dependencies`; nothing
  in its bundle imports it any more. The 1.x SDK remains only as a test dependency of
  `@robota-sdk/agent-mcp`, for its legacy-era fixture host.
- 115e104: **A command's caller can cancel what a skill command starts, including while the skill is prepared.**

  `ISessionCommands.executeCommand` takes an optional trailing `{ signal }`. For a skill command it
  reaches the turn the skill submits or the fork it runs, and the work before them: a cancel stops the
  skill's activation before or after its shell expressions (once they start, all of them run to the
  end), refuses a turn not yet started and interrupts one that is, and stops a fork. A command cancelled this way
  rejects with the signal's reason whichever step the cancel reached, and a cancelled fork is not
  recorded as an error. Before, a cancel that landed before the skill submitted its turn found nothing
  for `abort()` to stop, and the turn then ran; a fork skill run as a command ignored the cancel. A
  command that starts neither a turn nor a fork ignores the signal; every existing call keeps its shape.

  A fork skill now receives the signal of whatever runs it, so a fork the model starts inside a turn
  stops when that turn is aborted instead of running on.

  `robota acp` hands each `/command` prompt's signal to the command, so `session/cancel` stops a skill
  command's turn or fork even when it lands before the turn has started.
- e5a4254: **An editor that offers its file system carries the file tools' reads and writes.**

  `Read`, `Write` and `Edit` take an optional `editorFiles` port (`IEditorFileAccess`), asked at each
  call. On the host, after the tool's containment check (the permission gate has already decided),
  `Read` returns the editor's text, unsaved changes included, and `Write` hands the content to the
  editor; `Edit` reads where `Read` reads and writes where `Write` writes. The editor's text keeps
  `Read`'s byte budget, binary refusal, formatting and cancellation, and an editor failure becomes the
  tool's error result. `Glob` and `Grep` still search the disk and end their result with a note saying
  so while an editor is attached. A sandbox with its own filesystem still carries every file tool, and
  commands never use the editor. `createDefaultTools` and `createCodingPack` pass `editorFiles` through
  to those tools only.

  The ACP agent transport records the editor's `clientCapabilities.fs` and, once `session/new` binds the
  session, hands the host an access through the new `onEditorFileAccess` option that sends
  `fs/read_text_file` and `fs/write_text_file` for that session, for what the editor offered; stopping
  the transport withdraws it. `robota acp` connects the two, so Read, Write and Edit go through the
  editor in an editor that offers `fs`; `terminal/*` is not used.
- fbb287d: Show a finished MCP tool call's app in an opaque frame with a source-bound JSON-RPC bridge. App callbacks use the session's view authority and permission prompt. Session changes and frame disposal reject pending local requests.

  Hosts can provide a sandbox URL through `SessionSurface`. The web GUI serves a separate sandbox document with content restrictions and `Connection-Allowlist` enforcement. App execution requires Chromium 158 or newer and native network isolation; other browsers and hosts without the response policy show an unavailable message and retain the text result. A surface without a sandbox URL never reads the app document.
- 08e3f80: Keep E2B out of the base Node installation and defer SDK loading until stock hosted execution is selected. Install `e2b@2.51.0` alongside the CLI in the same project or global prefix to enable that capability. A missing SDK produces installation guidance before admission requests and never falls back to host execution. Public E2B exports and injected executors remain compatible; stock native binaries retain the embedded SDK, and consumer native builds require it as explicit build tooling.
- f78fe5f: Publish a release candidate whose packed artifacts were rebuilt before external-consumer verification.
- d157f4b: ARCH-008 — `configured CLI` resolves presets through the composition kernel's per-call registry, so there is one
  preset resolution path instead of two.

  - **`@robota-sdk/agent-product`** — `IProductProfile` gains two optional fields. `presetRegistry` lets a
    consumer hand in an `IPresetRegistry` it already built (`createPresetRegistry`); when present the
    assembler ADOPTS that instance instead of building a second, equivalent one, so `product.presets` is
    that very object. This is the seam for a shell that must resolve a preset BEFORE it can build its
    profile — a preset can carry the `model` and `agentName` the profile is itself constructed from, so
    "resolve, then assemble" is a real ordering constraint. `presetContext` carries the override layers
    (`cliOverrides` / `explicit`) used when resolving `defaultPresetId`, so `product.defaultPreset` is the
    caller's full resolution rather than a variant missing its overrides. R8 is unaffected: the registry is
    still instance-scoped and no module-level state is read or mutated. Both fields are optional and the
    existing `presets` + `defaultPresetId` shape behaves exactly as before.
  - **`@robota-sdk/agent-cli`** — `resolveCliPreset` is replaced by `resolveShellPreset(externalPresets,
  args, settingsPreset)`, which builds the per-call registry, resolves over it, and returns
    `{ registry, presetId, context, options }` as one value. `createSelectedProductProfile` takes that whole value,
    so the shell cannot hand the kernel a registry, id, or override context other than the ones it actually
    resolved with. `configured CLI`'s startup path no longer reads `agent-preset`'s module-global resolver; that
    registry remains only as the in-session `/preset` DISCOVERY surface, which is executed inside the
    session and has no handle on the assembled product. Both surfaces are fed by the one
    `loadExternalPresets()` call, so they cannot disagree.

  End-user `configured CLI` behavior is unchanged: the same preset resolves to the same options, external presets
  in `the configured user data directory*.json` remain visible to both `--preset <id>` and `/preset`, and the assembled
  command-module set, provider surface, tool set, subagent roster, and permission posture are untouched.
- e82215f: **ARCH-011: replace the ambiguous transport lifecycle stub with executable conformance.**

  `ITransportAdapter` now requires a frozen `service | runner` lifecycle descriptor. `start()` resolves
  at the concrete transport's documented readiness boundary; start before attach and repeated active
  start reject a stable lifecycle error, repeated stop is safe, and stopped adapters can reattach and
  restart.

  Runner adapters launch separately and expose a typed terminal outcome through
  `waitForCompletion()`. The registry accepts base adapters, rejects duplicate names, keeps
  configuration as an optional capability, returns complete ordered records whose pending slots become
  registry-owned `abandoned` outcomes on stop/rollback, and exposes a real-runner-only first-failure
  wait. It serializes startup/stop, rejects active restart before mutation, and reverses partial startup
  from the currently failing adapter with typed safe rollback details. Runtime host and serve mode
  propagate real nonzero runner results without treating normal shutdown abandonment as failure.

  HTTP, MCP, both WebSocket adapters, WebRTC, and headless invoke one shared public conformance kit.
  The former `TuiTransport` export is removed because it ignored the attached session; use `renderApp`
  or `TuiInteractionChannel`, which honestly own their session lifecycle.
- 0c07176: **BREAKING — ARCH-021: child-process subagents compose the PRODUCT's surface, not imported defaults.**

  The child-process worker built its surface from `createDefaultProviderDefinitions()` and `createDefaultTools()` — a fixed six-vendor registry and the framework's default tool tier — while the composition root had already handed the runner the fully composed surface and the runner dropped it. So a product's custom providers and pack-contributed tools reached an **in-process** subagent and not a **child-process** one, and ARCH-006's landed invariant "every tool the configured CLI runs comes from a pack" was **false in the child**: dropping a pack did not drop its tools.

  This is the second finding at that line. ARCH-010 — judged BLOCKER, a subagent `Read` returning `/etc/hostname` — patched one argument there and left the reconstruction standing.

  ```ts
  // the port: what the product composes, stated by the composition root
  export interface ISubagentWorkerComposition {
    createTools(context: { readonly cwd: string }): IToolWithEventService[];
    readonly providerDefinitions: readonly IProviderDefinition[];
  }

  export function runSubagentWorkerMain(composition: ISubagentWorkerComposition): void;
  ```

  **Why a recipe and not a broker.** A composition cannot be projected across a process boundary because it is _code_: `createProvider` is a function and a tool carries `execute`. The two sound answers are to proxy the instances or to stop expressing the contract as instances. Proxying loses on containment — a proxied tool executes in the **parent**, bound to the parent's checkout, while a worktree-isolated child's execution root is a different directory — and a prior-art sweep found **no specification that defines a per-call working root for a proxied tool invocation** (MCP roots are session-scoped and pull-based). So the recipe crosses and the child builds an equivalent surface at its own root, which is what every comparable product does.

  **Per package, classified against each barrel:**

  - **`agent-subagent-runner` (major)** — `runSubagentWorkerMain` gains a **required** parameter; `ISubagentWorkerComposition` is added to the barrel; `ISubagentWorkerReadyMessage` gains `composedToolNames?`; and the `@robota-sdk/agent-provider-defaults` **dependency edge is removed**.
  - **`agent-cli` (patch)** — composition-root wiring plus one new internal `product/` module; no barrel change.

  **The structural guarantee reaches one axis, and the document says so.** Deleting the manifest edge makes the **provider** axis a compile error, because that package solely owns `createDefaultProviderDefinitions`. The **tool** axis cannot be cut the same way: `createDefaultTools` is barrel-exported by `agent-framework`, which this package must keep for `createSubagentSession`. That axis is held by a new `harness:scan` check instead — and it is the axis with the failure history, so claiming compile-time enforcement across both would have been an overclaim exactly where it matters. The cause (no defaults-aggregator leaf for the tool surface) is tracked as ARCH-035.

  **Fail closed on what a recipe cannot reproduce.** A recipe carries anything that is a pure function of (execution root, serialized payload, ambient durable state) — not a live, unrepeatable handle. Today that is `sandboxClient`, and it is reachable with public code (`E2BSandboxClient` and `InMemorySandboxClient` are both on `agent-tools`' barrel). The composition root now **refuses** to select the child-process runner in that case, naming the capability, rather than yielding a sandboxed parent with a host-tool child. Projection is tracked as ARCH-033.

  **Verified per run, not by construction.** The child declares its composed tool names in `ready`, so the built binary can be asked what it actually composed. Measured on the real artifact: `["Shell","Bash","Read","Write","Edit","Glob","Grep","WebFetch","WebSearch","AskUserQuestion"]` — `pack-coding`'s surface, from the product's own packs.

  **Also filed rather than folded in:** ARCH-034 (in-process and child-process subagents get different tool surfaces), ARCH-036 (`deps.builtInAgents` is dropped by the child-process path), SEC-009 (`apiKey` rides in the IPC start payload; comparable products use the child's environment).
- 4772067: **BREAKING — ARCH-031: the subagent seam is derived from its transport SSOT instead of copied.**

  One field family — what a subagent job IS — was declared three times as independent shapes and carried
  between them by six hand-written object literals that nothing checked for totality. A field added to
  either side had to be hand-copied at every hop, and a miss compiled clean as a silent no-op. TYPE-003
  named this cause and derived one hop; the next two changes each dropped a field at a hop it had skipped
  (CORE-025's permission policy, and ANALYTICS-001's `usage`, dropped in the very commit that added it).

  ```ts
  // now, in @robota-sdk/agent-interface-transport
  export type ISubagentSpawnRequest = Omit<IAgentBackgroundTaskRequest, 'kind'>;
  export type ISubagentJobResult = Omit<IBackgroundTaskResult, 'kind' | 'exitCode' | 'signalCode'>;
  ```

  All four projections collapse to spreads. `parentTaskId` and `providerProfile` now reach the runner
  because they exist on the source, not because someone remembered them.

  **Per package, classified against each barrel:**

  - **`agent-executor` (major)** — the barrel loses `ISubagentSpawnRequest` and `ISubagentJobResult` (they
    moved to their owner; re-publishing them here would be a pass-through re-export). `ISubagentJobStart`
    and `ISubagentJobHandle` rename `jobId` → `taskId`, `ISubagentJobStart` gains `worktree?`, and
    `ISubagentWorktreePrepareRequest` renames `jobId` → `taskId`.
  - **`agent-framework` (major)** — the barrel loses eleven type-only re-exports of `agent-executor`-owned
    types. They carried zero runtime values, so they bought none of the assembly convenience a runtime
    facade exists for, while making one field family look like it had three owners. Separately,
    `ISpawnAgentTaskRequest.permissionPolicy` goes optional → **required**.
  - **`agent-subagent-runner` (major)** — `ISubagentWorkerStartPayload` renames `jobId` → `taskId` and gains
    `worktree?`. This package is not in the item's declared `area:`; the audit that caught it is the reason
    it is here.
  - **`agent-interface-transport` (minor)** — two new barrel exports; nothing removed or renamed.
  - **`agent-core` (minor)** — **two** new barrel exports. `DEFAULT_BACKGROUND_PERMISSION_POLICY` is the
    intended one; collapsing the hand-listed permissions block to `export *` also surfaced
    `clearRegisteredToolArgumentKeys`, which the old list had omitted. It is documented as public rather
    than re-narrowed — a barrel that cannot fall out of step with its owner is the point of the collapse.
    Nothing was removed: all nine previously-listed permission types remain on the barrel.
  - **`agent-cli` (patch)** — migrated as the only in-repo implementer of `ISubagentWorktreeAdapter`; no
    barrel change.

  **`permissionPolicy` is now required at the spawn boundary**, and its default is one exported constant
  owned by the permission SSOT. It was previously applied as `?? 'inherit-allowlist'` in the middle of a
  projection, in **two** packages independently, with nothing keeping them equal — a security-relevant value
  whose default was declared twice. Every spawn site now states its own policy.

  **The worktree identity moved to the runner envelope.** It is runner-produced — the worktree does not
  exist when a caller builds a request — so it rides on `ISubagentJobStart.worktree` and crosses the IPC
  boundary there. The runner no longer also rewrites `request.cwd`, which had given ARCH-010's execution-root
  rule two carriers that could disagree. `branchName` **relocated rather than being deleted**: it has no
  reader in this repository today, and for a library that is not a reason to drop a legitimate contract.

  **Renames are consistent across the SPI** (`type` → `agentType`, `jobId` → `taskId`) rather than applied to
  one shape, which would have left two names for one identifier in a single file. The IPC validator's
  string-literal keys are now typed against the contract, so the next rename is a compile error instead of a
  runtime rejection of every start payload.
- 4f3c075: Assemble complete, verified package generations before switching build output; preserve the previous generation on build failure and pack only verified regular-file images. Include copied CLI web assets in affected-build ordering and artifact transfer. Preserve the CLI version in managed build paths. Public runtime contracts remain compatible (patch).
- 7d9cc66: Expose declarative contribution descriptors for installed bundles and resolved MCP sources,
  including source generations, host capability requirements and compatibility diagnostics.
  Revalidate MCP approval, source identity and workspace trust before new dispatch, preserving
  outcomes of calls already started and refusing retained tools after shutdown.
- 7d9cc66: Resume hosted conversations in freshly provisioned workers using verified checkpoint records while rebuilding current prompts, policy and execution state.
- 7d9cc66: Load declared JSON and inline bundle MCP configurations with selected-source containment, ordered whole-server replacement and file provenance. Route packaged servers through normal CLI/app MCP startup with namespaced identities, existing trust/approval/authority gates, disable overlays and value-free compatibility diagnostics.
- 6fab98f: **BREAKING — DIST-006: the built `configured CLI` binary could not spawn a subagent at all.**

  `/agent run` failed on every distributed build with `Subagent worker exited before result: exit code 1`. The child's real stderr was `Cannot find module '…/agent-cli/dist/node/child-process-subagent-worker.js'`. `getDefaultSubagentWorkerPath()` resolved the worker relative to its own `import.meta.url`; INFRA-028 bundles every workspace package into `agent-cli/dist/node/bin.js`, so at runtime that directory is **agent-cli's** dist, where the worker was never emitted. It worked from source, which is why nothing caught it.

  **Second occurrence of one cause.** `agent-subagent-runner/tsdown.config.ts` already carried a comment naming this exact failure: _"Without this entry the file never existed, so the child-process subagent silently failed from any dist build."_ That fix put the worker next to its OWN package's bundle; bundling then moved the resolver's notion of "next to me" one package along.

  **The defect was the function, not the missing file.** `getDefaultSubagentWorkerPath()` answered _"where is my worker file on disk?"_ from a library that cannot know — the answer is a property of the packaging step. Emitting the file where the resolver looks would have fixed **one of three shipped artifacts**: the npm bundle, but not the Bun single-file binaries published on every tag, nor the Electron desktop sidecar that embeds them. A compiled single-file executable has no sibling directory to emit into.

  ```ts
  // removed — a question no library can answer
  export function getDefaultSubagentWorkerPath(): string;

  // now: the composition root states how to start a copy of ITSELF
  export interface ISubagentWorkerEntry {
    readonly execPath: string;
    readonly args: readonly string[];
    readonly execArgv?: readonly string[];
  }
  ```

  `IChildProcessSubagentRunnerOptions.workerPath` → **`workerEntry`**, and the runner `spawn`s `execPath args… --__agent-subagent-worker` instead of forking a module path. `configured CLI`'s own entry enters worker mode through the new `runSubagentWorkerMain()`, so **there is no second artifact and no path to get wrong**. The one seam satisfies all three shapes: a bundled Node build names the file it is executing, a `tsx` source run names the same and adds `--import tsx`, and a compiled binary names _nothing_ — `process.execPath` is the binary, and re-executing it re-enters its embedded entry.

  **Per package, classified against each barrel:**

  - **`agent-subagent-runner` (major)** — the barrel loses `getDefaultSubagentWorkerPath` (deleted, not renamed) and gains `SUBAGENT_WORKER_MODE_FLAG`, `isSubagentWorkerModeArgv`, `runSubagentWorkerMain`, `ISubagentWorkerEntry`. `IChildProcessSubagentRunnerOptions` renames `workerPath` → `workerEntry` and drops `execArgv` — it now has exactly one owner, on the entry descriptor. The separate `child-process-subagent-worker` bundle entry is gone.
  - **`agent-cli` (patch)** — composition-root wiring only; no barrel change.

  **Two things this also repairs, both found in review:**

  - **The child's stderr was discarded** (`stdio: [..., 'ignore', 'ipc']`), so a worker that died before its first IPC message reported only an exit code. That is why occurrence #2 had to be diagnosed by hand. It is now captured, bounded, and appended to the error, making the next occurrence self-reporting.
  - **A source run executed the BUILT worker, not the source worker**, because package `exports` resolve to `dist`. `resolveExecArgv`'s `--import tsx` branch was therefore dead code. Self-fork names the entry actually running, so source runs finally run source.

  **Verified against the artifacts, not from source:** the built `dist/node/bin.js` and a real `bun --compile` single-file binary each complete the worker IPC handshake (`{type:'ready'}`), each refuse a hand-typed flag with no IPC channel (exit 2, "Silence is not success" — measured on both), and the shipped bundle no longer contains the string `child-process-subagent-worker.js` — there is nothing left to look for.
- 7d9cc66: Add owner-side clean E2B worker provisioning and verified filesystem recovery with fresh identity and epoch, explicit failure reconciliation, and no paused-memory execution fallback.
- dfde075: Generated products can select a CLI package binary, version and build label, native host entry and artifact name, and desktop identity. Artifact metadata records the source version and provenance. Clean-tree generation copies only the committed source tree, while the built-in desktop remains packageable without generation.
- cf4fff8: Generated products can declare home-relative operational defaults and choose shared user/project settings sources. Installed artifacts scope ambient canonical variables to their product identity before file selection and child execution. Use matching PRODUCT_ID with canonical overrides or product-prefixed aliases.

  The public startCliEntry function installs the complete CLI diagnostics and crash policy while preserving startCli worker dispatch. Diagnostics use the configured CLI name; headless Restricted runs report ignored project settings and trust refusals name the full product command.
- 1e40b5b: Move handoff source/destination orchestration and its contract from agent-framework to the session-mobility owner. Import `HandoffSource`, `HandoffDestination`, and their option types from `@robota-sdk/agent-interface-session-mobility`. Mobility now applies offer and authority decisions directly, while the CLI supplies wire effects and the session-record decoder. A successful offer no longer returns a mutable authority transaction.
- f3fe3db: The terminal renderer no longer reads `PRODUCT_SCREEN_READER_STARTUP_QUIET_MS` or
  `PRODUCT_SCREEN_READER_PREPARK_MS` from the process environment. SDK hosts calling `renderApp`
  directly should pass raw timing choices and diagnostic labels through the new optional
  `screenReaderPacing` render option. Without it, the renderer uses its existing 900 ms startup
  quiet period and 50 ms pre-write park when screen-reader mode is enabled. The configured CLI still
  reads the same environment variables and preserves their validation, bounds, and warnings.
- 724d5b6: The terminal renderer no longer reads `PRODUCT_IME_CURSOR` or `PRODUCT_TURN_MARKS` from the process environment. SDK hosts calling `renderApp` directly should pass cursor and turn-mark choices through the optional `terminalCapabilities` render option. Without a host choice, the renderer keeps its terminal and TTY defaults. The configured CLI still reads both environment variables and preserves its exact `1` and `0` overrides.
- 7d9cc66: Add owner-hosted organization control and OpenAI-wire gateway composition with anchored authority, mandatory verified audit, durable effect reservations, provider inventory cleanup and private content receipts. OpenAI profiles can opt into operation identities preserved across SDK retries.
- c6c56a6: Move the concrete `GitWorktreeIsolationAdapter` (git CLI + filesystem I/O) out of the reusable
  `@robota-sdk/agent-executor` runtime-primitives package into the `@robota-sdk/agent-cli` composition
  root, restoring the executor's "creates no Git worktrees" boundary (ARL-02 / ARCH-FIX-024, INFRA-031).

  **Breaking (`@robota-sdk/agent-subagent-runner`):** `worktreeAdapter` is now a **required** option on
  `createChildProcessSubagentRunnerFactory` / `IChildProcessSubagentRunnerOptions`. The concrete git
  default (`createGitWorktreeIsolationAdapter()`) has been removed — inject the adapter at the composition
  root. `@robota-sdk/agent-executor` no longer exports `GitWorktreeIsolationAdapter`,
  `createGitWorktreeIsolationAdapter`, or `IGitWorktreeIsolationAdapterOptions` (the
  `ISubagentWorktreeAdapter` port and `WorktreeSubagentRunner` remain). CLI runtime behavior is unchanged.
- bad976f: Persist turn and tool intent before effects, restore interrupted calls with unknown outcomes, reap owned foreground shell groups after owner death, and prune proven dead peer announcements.
- 7d9cc66: Load external name-only plugin manifests without inventing optional metadata. Select the recorded
  installed source instead of the lexically last cached directory, refusing invalid, missing or
  ambiguous revisions. Check the installed identity as well as the manifest name for disablement.
- 7d9cc66: Pass the child execution root and restored sandbox to hook composition. The stock CLI explicitly refuses command and HTTP hooks for separate task workers whose hook capabilities are unavailable, instead of executing those hooks on the host.
- df02568: Local OpenAI-compatible servers can be set up without saving a placeholder API key. Explicit credentials and environment references remain effective for authenticated servers and connection tests. Optional credentials are managed through the user-only provider edit command.
- 7d9cc66: Connect explicitly selected stateless MCP servers through product startup. Preserve and expose the selected protocol, bind activation approval to it, refuse unsupported selections, and report unavailable protocol capabilities without widening process or network authority.
- 7d9cc66: Add explicit MCP Skills selection, bounded supervisor access and persistent host content consent.
  Users can inspect verified instructions, approve the exact content fingerprint and withdraw consent;
  models can discover metadata only. Consent stays separate from server admission and model-turn activation.
- 7d9cc66: Route discovered MCP Skills through the shared skill command runtime with lazy verified content, source-bound invocation names, current user consent and execution-owned activation cleanup. Keep remote shell expressions inert and defer queued user skill reads until their own turn executes.
- 4b76cfa: NEUT-005 (wave 2): restore an actionable context-capacity hint at the surface tier, neutrally. The zero-dependency `agent-core` layer emits a product-neutral hard-capacity notice and exposes the `IAgentConfig.contextCapacityHint` seam (wave 1). This wave wires that seam end-to-end without baking product vocabulary into a neutral library:

  - `agent-session`: `ISessionOptions.contextCapacityHint` is forwarded into the ConversationAgent config (`buildConversationAgent`), making the core seam reachable from the consuming layer.
  - `agent-framework`: new `deriveContextCapacityHint(commandModules)` derives the concrete remediation wording from the surface's OWN registered command set (names a registered `compact` command → `"Run /compact and retry."`; `undefined` when none, leaving the neutral core default). It is applied automatically in interactive session assembly across the TUI, print, and `--serve` surfaces.
  - `agent-cli`: the default command set registers `/compact`, so end users regain the actionable hint.
  - `agent-interface-transport`: reworded the `'allow-project'` permission comment so it no longer hardcodes a storage path (the location is owned by the consuming layer), matching the `agent-session` twin.
- 796ddb4: Use a neutral default MCP client name and let hosts supply their own protocol identity. configured CLI startup now explicitly supplies its prior `host-configured MCP client name` name, preserving its initialize handshake; embedders relying on that implicit name can set `clientInfo` explicitly.
- e13c30c: MCP servers now publish a neutral submission tool by default. Hosts that need the previous
  `<configured-submit-tool>` tool must pass `submitTool: { name: '<configured-submit-tool>', description: '...' }` to
  `createAgentMcpServer`, `createMcpTransport`, or `createMcpHttpHost`. The configured CLI supplies its
  existing name and description for both stdio and HTTP carriers.
- 90e7a10: The default background observer warning code and exported `OBSERVER_FAILURE_WARNING_CODE` value
  change from `PRODUCT_BACKGROUND_OBSERVER_FAILURE` to `BACKGROUND_OBSERVER_FAILURE`. Hosts matching
  the old warning code should match the new neutral code or provide `observerFailureWarningCode` in
  their background manager or session options. The configured CLI supplies its existing code explicitly
  across print, goal, serve, MCP, and TUI sessions.
- 3ad60a4: Accept public packed manifests with the private field omitted when publishing retained release artifacts.
- 2db1b97: Remote-control pairing binds to the negotiated DTLS certificate.

  - The Node host reads the remote fingerprint from the certificate the DTLS layer verified, not from the answer's
    SDP text, and builds the pairing gate once the DTLS handshake completes.
  - An SDP must advertise exactly one DTLS fingerprint. `extractDtlsFingerprint` now throws when two different
    fingerprints are present, and `extractDtlsFingerprintAttribute` returns the algorithm with the value.
  - A start takes one answer (host) and a connection takes one offer (browser client); a later description is
    ignored.
- fcb0da3: PAYLOAD-2153: make external-payload replay stable across Linux, macOS, and Windows.

  - Add the domain-free `@robota-sdk/agent-file-authority` leaf with bounded, root-relative reads over retained native handles and a typed, path-safe refusal taxonomy.
  - Route session replay and framework project reads through the shared authority while preserving their existing domain-specific budgets, integrity checks, and error mappings.
  - Expose the canonical safe session-id predicate through the framework facade so CLI exact-session lookup stays within the SDK package boundary.
  - Package the pinned native bridge in clean-installed Node CLI archives and exact-host standalone Bun binaries, refusing unsupported or mismatched targets before artifact mutation.
- 07b627f: A local peer can now be answered, and what its turn may do depends on where it runs.

  - `agent-core`: the permission evaluator takes a peer turn's authority as one more input
    (`IPermissionEvaluationContext.peerTurn`), decided after the deny list and ceiling and before
    bypass and allow rules. A peer on another host uses no tool. A peer on the same host may use an
    inspect-class tool that declares `workspacePaths`, only when every named location resolves inside
    the workspace and is not a credential (`isSecretPath`); write and execute tools are refused unless
    enabled, and then every use asks. A tool declaring `repliesToPeer` exists only in a peer turn and
    asks once the turn used another tool. New: `isToolAvailableInPeerTurn`, `TPeerReach`,
    `IPeerTurnAuthority`. `IRunOptions.withholdHostedTools` leaves a provider's hosted tools out of a
    run's requests (`nativeWebTools` with `false` withholds a hosted tool for one call).
  - `agent-tools`: `Read` and `Glob` declare the arguments that say where they look. `Grep` does not:
    it reads files it was never named, so a peer turn does not get it.
  - `agent-session`: `ISessionRunOptions.peerReach` makes a run a peer turn for the permission policy;
    every ask in it needs a fresh approval, and its requests carry no provider-hosted tool. `ISessionOptions.allowPeerChanges` enables write and execute
    tools for same-host peer turns.
  - `agent-interface-session`: `ISubmitOptions.peer` (`IPeerTurnContext`) carries a peer turn's reach,
    the message it answers and the session a reply goes to.
  - `agent-interface-session-mobility`: `IPeerMessage.inReplyTo` threads a conversation;
    `peerReachOf(admission)` maps admission to a reach.
  - `agent-framework`: a peer turn is offered what its origin allows, and a new `peer_reply` tool
    answers the peer that sent the message, threaded to it. The setting `peers.allowChanges` enables
    write and execute tools for same-host peer turns.
  - `agent-ui-terminal`: a permission prompt in a peer turn names the requesting peer.
  - `agent-cli`: incoming peer turns carry their reach and reply route; a conversation is limited in
    depth and in how often this session answers it, and a reply over a limit is not sent and the
    operator is told.
  - `agent-provider-anthropic`, `agent-provider-openai-compatible` (Qwen): a request whose
    `nativeWebTools` sets a hosted tool to `false` is sent without it.
- 853e585: Print mode (`-p`, `--goal`) waits for stdout and stderr to flush before exiting, so a result larger than the pipe buffer is no longer cut off when stdout is a pipe on macOS (for example `-p /help --output-format json`).
- 44bd221: Allow the desktop CLI to start and reconnect to its workspace daemon on Windows using private storage and a native local control pipe that verifies process ownership.
- 253c261: Publish the exact preverified package artifacts and start dependent release jobs only after their prerequisites succeed.
- 5ccd1e9: Add the browser remote client (REMOTE-009 Stage D) — the P2P peer that opens the pairing URL and
  co-drives a live session over WebRTC. `agent-web-ui` gains a native-`WebSocket` signaling client, a
  fail-closed responder pairing gate (session exposed only after the DTLS-fingerprint-bound handshake
  accepts), an RTC data-channel session client with the same contract as the WS client, a
  fragment-injected `spa/remote.html` static entry, and the REMOTE-007 permission/ask render+answer
  (the paired owner answers its own prompts — local == remote) shared by both the WS and RTC clients. It
  reuses the isomorphic `@robota-sdk/agent-remote-pairing` leaf and takes no node/werift dependency.
  `agent-cli` removes the fabricated client-URL default and fails closed when
  `transports.webrtc.options.clientUrl` is unset (no dead link).

  (Bump targets corrected during REL-023 triage: `@robota-sdk/agent-web-ui` was dissolved by GUI-006 (#1141, 2026-07-12) before this work was ever published; the browser client described here now lives in `@robota-sdk/agent-transport-webrtc-web`.)
- c7fa299: REMOTE-003 + REMOTE-006 (merged — net behavior; the interim deny-by-default gate never appeared in a
  published version): commands now carry an invocation source. A `'remote'` value is added to the command
  invocation source (SSOT relocated to `@robota-sdk/agent-interface-transport`, re-exported by
  `agent-framework`) and an optional `source` is threaded into
  `IInteractiveSession.executeCommand(name, args, source?)` (defaults to `'user'`, so all local callers are
  unchanged). The shared `createWsHandler` tags transport-origin commands `'remote'`. Policy: local == remote
  (owner principle) — pairing is the sole trust boundary, so a transport-origin command runs exactly as a
  locally-typed one under the universal permission system (permission modes + PermissionEnforcer + the
  ask/approval handler); `createDefaultRemoteCommandPolicy()` allows by default. The `IRemoteCommandPolicy`
  seam remains as an OPTIONAL, user-configured restriction, and the genuinely-remote WebRTC path stays
  pairing-gated.
- 7d9cc66: Connect the desktop to an owner-bound remote task through scoped TLS credentials, durable replay protection, current company authority and a separate native operator approval channel. Keep remote credentials and local filesystem capabilities outside the renderer's remote task connection.
- 7d9cc66: Reconstruct visible session history from verified hosted conversation checkpoints without importing old system messages or execution events.
- 7d9cc66: Retain an owner shutdown signal received while a served runtime initializes, and release its signal handlers when the run settles.
- 837caee: Release the verified runtime through retained publication artifacts and parallel delivery workflows.
- 7d9cc66: Require hosted admission protocol v2 with signed root-task ownership. Add a pinned E2B SDK connector that checks admitted worker ownership and network configuration before connecting, keeps management credentials outside task operations, and retains provider teardown failures.
- d19feda: Build a separate verified headless Bun artifact for the Electron desktop app. The full CLI binary and npm entry remain available; the desktop resource now copies the smaller presentation-free artifact while preserving the `--serve` wire and launch contract.
- 0f15760: Withhold runtime transport credentials and telemetry exporter settings from commands started with a captured environment, including skill preprocessing. Preserve runtime authentication, telemetry export, product identity and explicit provider credential opt-ins.
- 833afe1: Remove the remaining polynomial-ReDoS backtracking (SEC-003, CodeQL `js/polynomial-redos`) and stop the DTLS fingerprint binding to SDP free text.

  **`extractDtlsFingerprint` (agent-remote-pairing) — remote-reachable, pre-authentication.** Unlike the rest of this class, the SDP it parses arrives over the signaling relay, which the pairing design treats as untrusted, and it is parsed _before_ the channel-binding confirmation — on the browser peer, before `setRemoteDescription` too. Unanchored, `a=fingerprint:\S+\s+…` restarted from every offset in a non-space run: 5.0 s on a 400 KB SDP. It is now anchored to the start of an SDP line (`/^…/m`), which is linear and also stops the extractor from returning a value smuggled into another line's free text (`s=`, `i=`, an unrelated attribute) — text no DTLS stack reads, and which a relay controls. **Behaviour change:** a mid-line `a=fingerprint:` is no longer recognised. Every SDP a WebRTC stack emits puts the attribute at the start of its own line, so no real SDP is affected. A session-level line can still shadow a media-level one; that residual is recorded in the SEC-003 backlog.

  **Trailing-run trims (agent-framework, agent-cli, agent-tools).** `replace(/-+$/, '')`-shaped regexes have no start anchor, so the engine retried the run from every offset inside it and each retry rescanned to the end — 3.0 s at 100 K characters, ~50 s at 400 K. The memory topic sanitiser, the provider profile-name sanitiser, the model-command tool-name projection, the npm registry URL builder, the git-worktree path-segment sanitiser and the sandbox-root normaliser now use linear index scans (`trimEdgeChars` / `trimTrailingChars` in agent-framework, local helpers elsewhere), proven equivalent to the regexes they replace over every string of the relevant alphabet up to 12 characters.

  **Whitespace-ambiguity parsers (agent-framework).** The skill and agent-definition frontmatter list splitters used `/\s*,\s*/`, whose whitespace run overlapped nothing after it on a failed comma — 12.6 s on a 200 K run. They now split on `','`; the padding was already removed by the `.trim()` that follows, so the parsed lists are unchanged. The `.git` `gitdir:` pointer and the task-file open-item matcher used `\s*(.+)$` / `\s+(.+)$`, where `\s` and `.` both match a space; the capture is now pinned to start non-space, which accepts exactly the same inputs (verified exhaustively) and removes 14.5 s and 15.4 s worst cases.

  **`WebFetch` HTML-to-text (agent-tools) — carried no CodeQL alert.** Found by sweeping for the same shapes rather than the flagged lines, and the only quadratic here whose input is a live response body from an arbitrary URL. `<[^>]+>`, `<script[\s\S]*?</script>` and `<style…>` each restarted from every opener that had no terminator: 12.6 s on 200 KB of `<`, and the 5 MB the fetch allows would have taken hours. All three are now single-pass scans, verified character-for-character identical to the regexes over ~800 K generated inputs.

  Apart from the `extractDtlsFingerprint` anchoring noted above, no behaviour changes: every fix accepts the same inputs and produces the same values, and each ships an equivalence test pinning that.
- 5783499: Harden file, HTTP, relay, hosted-runtime, editor, and native path boundaries against resource exhaustion, short writes, path races, and integer narrowing.

  Editor integrations now carry `Read`, `Write`, and `Edit` only when their `IEditorFileAccess` adapter declares `pathAuthority: 'stable-root'`; pathname-only adapters continue to receive disk-search notices, while file operations use the tools' stable disk authority. Existing adapters that can prove stable rooted access should add the marker to retain editor-buffer reads and writes.

  `HttpDagRuntimeProvider` accepts a `token` option and applies it to every orchestration and event-stream request so it interoperates with the authenticated native DAG runtime server.
- fde558e: Forward organization policy through TUI, print, and goal sessions so blocked commands are enforced consistently. Preserve print/goal preset generation, language, prompt-seed, and structured-response options through the headless channel, and guard declared session-capability projections against silent field loss.
- 7d9cc66: Expose verified skill supporting resources only within their owning turn or fork, using the current host consent and manifest.
- 62663ae: Harden local file writes, permission denials, monitor access, and one-time external event admission.
- 7d9cc66: Run the stock hosted CLI inside an admitted E2B task worker with broker-signed scoped access, pinned worker artifacts, runtime-owned input/output and provider cleanup.
- 7d9cc66: Observe scheduler queue intervals separately from pre-dispatch admission, permission and tool work.
  Preserve valid duration totals when live trace detail is bounded, reporting invalid evidence explicitly
  through content-free console and OTLP traces without altering dispatch, recovery or settlement.
- 7d9cc66: Require version-3 hosted admission with broker-signed cumulative usage and owner-selected runtime ceilings. Collect accounting before dispatch, on refresh and at completion; stop and release owned execution when accounting or limits fail. Operator deployments and issuers must migrate from version 2.

  Connect authenticated runtime loopback clients to the stock hosted worker daemon through owned provider command streams. Hosted serve requires a private owner-selected ingress configuration and uses a separate worker launch token; stop closes clients and the listener before cleanup settles.
- ce8c499: Consume the separately maintained workflow runtime in the self-contained CLI bundle while preserving existing workflows.
- 560758b: Update the bundled workflow runtime to preserve saved workflow node identities.

## 3.0.0-beta.106
### Patch Changes

- Accept public packed manifests with the private field omitted when publishing retained release artifacts.

## 3.0.0-beta.105
### Patch Changes

- Release the verified runtime through retained publication artifacts and parallel delivery workflows.

## 3.0.0-beta.104
### Patch Changes

- f78fe5f: Publish a release candidate whose packed artifacts were rebuilt before external-consumer verification.
- ce8c499: Consume the separately maintained workflow runtime in the self-contained CLI bundle while preserving existing workflows.

## 3.0.0-beta.103

## 3.0.0-beta.102
### Patch Changes

- 253c261: Publish the exact preverified package artifacts and start dependent release jobs only after their prerequisites succeed.

## 3.0.0-beta.101
### Patch Changes

- 5783499: Harden file, HTTP, relay, hosted-runtime, editor, and native path boundaries against resource exhaustion, short writes, path races, and integer narrowing.

  Editor integrations now carry `Read`, `Write`, and `Edit` only when their `IEditorFileAccess` adapter declares `pathAuthority: 'stable-root'`; pathname-only adapters continue to receive disk-search notices, while file operations use the tools' stable disk authority. Existing adapters that can prove stable rooted access should add the marker to retain editor-buffer reads and writes.

  `HttpDagRuntimeProvider` accepts a `token` option and applies it to every orchestration and event-stream request so it interoperates with the authenticated native DAG runtime server.
- 62663ae: Harden local file writes, permission denials, monitor access, and one-time external event admission.

## 3.0.0-beta.100

## 3.0.0-beta.99

## 3.0.0-beta.98

## 3.0.0-beta.97
### Minor Changes

- 0d43f37: **An editor can reopen an earlier conversation over ACP and offer the agent's slash commands.**

  `@robota-sdk/agent-transport-acp` sends `available_commands_update` once the editor holds the session
  id — the runtime's commands and the user-invocable skills, each with its argument hint — and again
  after a prompt that changed the list (a plugin reload, a preset). A host can supply `loadSession`;
  the agent then offers `session/load`, checks it exactly like `session/new` (the served directory, no
  editor MCP servers or extra roots, workspace trust), refuses it while a prompt runs, and replays the
  loaded conversation — what was typed, what the agent answered, and each finished tool call, a reused
  call id getting a row of its own — before it answers. The port makes the stored session current in
  the object the transport was attached to, so a host attaches a forwarder such as a session slot.
  The published narrow `IAcpTransportSession` contract remains supported: command listing and history
  display reads are optional capabilities. Loading is offered only with both the host port and the
  history read, so a session cannot be replaced without replaying its conversation.

  `robota acp` supplies the load: the editor may load a stored session of the folder it serves that
  this version can read, and the agent replaces its session with it and shuts the old one down. A load
  is refused while the current session has work in progress, and for a stored session with an active
  goal, a live loop or a schedule that restore would re-arm to fire, which would otherwise run unseen
  by the editor. With `--no-session-persistence` nothing is stored, so loading is not offered.

### Patch Changes

- e5a4254: **An editor that offers its file system carries the file tools' reads and writes.**

  `Read`, `Write` and `Edit` take an optional `editorFiles` port (`IEditorFileAccess`), asked at each
  call. On the host, after the tool's containment check (the permission gate has already decided),
  `Read` returns the editor's text, unsaved changes included, and `Write` hands the content to the
  editor; `Edit` reads where `Read` reads and writes where `Write` writes. The editor's text keeps
  `Read`'s byte budget, binary refusal, formatting and cancellation, and an editor failure becomes the
  tool's error result. `Glob` and `Grep` still search the disk and end their result with a note saying
  so while an editor is attached. A sandbox with its own filesystem still carries every file tool, and
  commands never use the editor. `createDefaultTools` and `createCodingPack` pass `editorFiles` through
  to those tools only.

  The ACP agent transport records the editor's `clientCapabilities.fs` and, once `session/new` binds the
  session, hands the host an access through the new `onEditorFileAccess` option that sends
  `fs/read_text_file` and `fs/write_text_file` for that session, for what the editor offered; stopping
  the transport withdraws it. `robota acp` connects the two, so Read, Write and Edit go through the
  editor in an editor that offers `fs`; `terminal/*` is not used.

## 3.0.0-beta.96
### Minor Changes

- 68dda38: MCP Apps: a tool's declared view can ride its result to a surface that can host it.

  `agent-mcp` declares the `io.modelcontextprotocol/ui` extension only when the host opts in
  (`IMCPOpenSessionOptions.apps`), on both protocol eras. A tool's `_meta.ui` reference (a `ui://`
  resource and its audience) is kept in discovery and the catalog only when the server declared the
  extension and resources too; a malformed declaration is reported by a fixed reason and the tool is
  still offered without a view, and a tool the server hides from the model is rejected with a reason
  rather than offered. `IMCPSession` gains `readResource` (a general `resources/read`, also on
  `MCPConnectionSupervisor`) and `apps`; a custom `IMCPSession` implementation must add `readResource`.
  After a successful call, `DiscoveredMCPTool` reads the declared resource and, when it is one
  `text/html;profile=mcp-app` document within the size bound, attaches `IToolResult.view`; otherwise the
  text result is unchanged and the omission is reported. The view never enters model context.

  `agent-cli` opts in only for the plain `--serve` host that the desktop app and web GUI drive, not the
  TUI, print runs, `mcp serve` or the ACP agent.

### Patch Changes

- fbb287d: Show a finished MCP tool call's app in an opaque frame with a source-bound JSON-RPC bridge. App callbacks use the session's view authority and permission prompt. Session changes and frame disposal reject pending local requests.

  Hosts can provide a sandbox URL through `SessionSurface`. The web GUI serves a separate sandbox document with content restrictions and `Connection-Allowlist` enforcement. App execution requires Chromium 158 or newer and native network isolation; other browsers and hosts without the response policy show an unavailable message and retain the text result. A surface without a sandbox URL never reads the app document.
- Keep E2B out of the base Node installation and defer SDK loading until stock hosted execution is selected. Install `e2b@2.51.0` alongside the CLI in the same project or global prefix to enable that capability. A missing SDK produces installation guidance before admission requests and never falls back to host execution. Public E2B exports and injected executors remain compatible; stock native binaries retain the embedded SDK, and consumer native builds require it as explicit build tooling.

## 3.0.0-beta.95
### Minor Changes

- c967c57: `robota acp` runs the agent as an Agent Client Protocol (v1) agent over stdio, so an editor that launches it (Zed, JetBrains and other ACP clients) can create a session, send prompts, see streamed replies and tool calls, approve or reject permission requests, and cancel a turn. Workspace trust, permission rules and the sandbox behave as in the terminal: the editor answers prompts and widens nothing. A folder that is not trusted yet is refused at `session/new` with the `trust` command to run, a working directory other than the one the agent was started in and any editor-supplied MCP servers or extra roots are refused, and a prompt that starts with `/` runs that command.

  New package `@robota-sdk/agent-transport-acp` provides `createAcpTransport`, the ACP `ITransportAdapter` the command uses.

  `@robota-sdk/agent-transport/node` gains `attachStdioCarrier`, the process-input bridge and close observation a stdio protocol carrier shares. `agent-transport-mcp` now uses it for its stdio carrier; its behavior is unchanged.
- 04a6de4: **Reasoning text a provider streams now reaches the editor as an ACP `agent_thought_chunk`, through a new `thinking_delta` session event.**

  `IChatOptions.onThinkingDelta`, `IRunOptions.onThinkingDelta` and `IResumeExecutionOptions.onThinkingDelta`
  (typed `TThinkingDeltaCallback`) carry reasoning text from a provider through the run, and the session
  options (`ISessionOptions.onThinkingDelta`, `ICreateSessionOptions.onThinkingDelta`) hand it to the
  session's owner. `InteractiveSession` emits it as `thinking_delta(delta)`, beside `text_delta`. The
  text is never part of the reply: it is not appended to the conversation, not streamed through
  `onTextDelta`, and the core adds no record of its own for it (no text-delta log entry, no
  `provider_stream_raw_delta`); a provider's own native payload capture and response metadata keep
  what the provider sent, as before. A reasoning delta counts as provider activity for the idle
  timeout whether or not anyone listens to it, so a model that is only thinking is not cut off. The
  existing `thinking(isThinking)` event is unchanged and remains the busy indicator. Where a provider
  sends no reasoning text, nothing is emitted and nothing new is switched on.

  `@robota-sdk/agent-interface-session` is a major change because a new session event name makes an
  exhaustive map over the event names stop compiling until it classifies the event.

  `@robota-sdk/agent-transport-acp` sends each non-empty `thinking_delta` to the editor as an
  `agent_thought_chunk`, in order with the message chunks, so `robota acp` shows the model's reasoning
  in the editor. A turn that streamed only thoughts still shows its result text, because only reply
  text marks a turn as streamed. The WebSocket wire, the HTTP stream, headless stream-json, `query()`
  and the terminal UI do not carry the new event in this change (`@robota-sdk/agent-transport` and
  `@robota-sdk/agent-ui-terminal` classify it as non-surface). A forked skill and an in-process subagent
  pass their reply text up but not their reasoning.

  Two providers already receive reasoning text and now report it. `@robota-sdk/agent-provider-openai`
  passes `response.reasoning_summary_text.delta` events of a streamed Responses call to
  `onThinkingDelta`; the API sends them only when the provider profile asks for a reasoning summary, and
  no request option changed; a summary streamed in several parts, and the summary of a later reasoning
  item, each start on a new paragraph (`\n\n`) so the parts do not run together.
  `@robota-sdk/agent-provider-openai-compatible` reports the text of Gemma's thought channel, which the
  provider already removed from the reply, as it streams across chunk boundaries, with each later
  channel of one reply on a new paragraph; the reply text is unchanged. No other provider reports
  reasoning, and Anthropic thinking is not enabled. A model fallback chain still moves to the next model when only reasoning had streamed.

  The scripted test provider (`@robota-sdk/agent-core/testing`) accepts an optional `thinking` string on
  a turn and delivers it through `onThinkingDelta` before the turn's text; the scripted session harness
  collects `thinking_delta` and now keeps a scripted tool-call turn's `usage`, which it used to drop.

### Patch Changes

- 09e7e21: **An MCP server's form-mode elicitation during a tool call becomes a Robota ask prompt.**

  `@robota-sdk/agent-mcp` opens a session with `elicitation: true` to declare form-mode elicitation and
  answer it: a request the server raises while a tool call is in flight (a server→client
  `elicitation/create` on the legacy era, an `input_required` round on 2026-07-28) is put to a person
  through that call's ask port (`IMCPToolCallOptions.ask`, which the discovered tool fills from
  `IToolExecutionContext.ask`) as one question titled with the configured server id and carrying the
  server's message as one bounded line, with Respond and Decline, then one question per field
  (choices, multi-select, yes/no, or free text validated against the field and re-asked once). The
  answer continues the same call; the re-sent `tools/call` that carries it is the protocol's
  continuation, not a replay, and a prompt is withdrawn when its call ends (an abort, or the call's
  own timeout) — when the last in-flight call to that server ends, if there are several, since a
  request names none of them. A request outside an in-flight call, or during a call that has no ask port, is
  declined; a dismissal, a failing port or a second rejected answer cancels; a field named like a
  credential is shown unmasked with a warning. URL mode is not offered. Without the opt-in nothing
  changes: no capability is declared and an `input_required` result still closes the carrier. An
  embedded request of another kind (sampling, roots) or more rounds than the client allows closes the
  carrier as `input_required` does; an embedded elicitation the client refuses on its face (URL mode,
  a malformed form) fails the call and leaves the carrier open.

  `@robota-sdk/agent-cli` turns the opt-in on for the interactive terminal and the serve host driven by
  the desktop app or the web GUI, which show the prompt, and leaves it off for print mode and for the
  two serve-runtime hosts with no prompt surface, `mcp serve` and the ACP editor agent.

  `@robota-sdk/agent-ui-web` renders an ask with `maxSelect` above 1 as a multi-select: options toggle
  (click or 1–9), Submit answers with the ticked values once `minSelect` is met, and a toggle beyond
  `maxSelect` is ignored, as in the terminal.
- 60f3965: **`robota mcp serve --ask-client` puts a caller's permission and ask prompts to the calling MCP client through elicitation instead of failing them.**

  `@robota-sdk/agent-transport-mcp`: `createMcpTransport`, `createMcpHttpHost`,
  `createMcpRemoteHttpHost` and `createAgentMcpServer` take `askClient`. Off by default, every prompt
  is a tool error as before. On, and when the client declared form-mode elicitation, a permission or
  ask prompt raised by that client's own call is put to it: a permission offers allow once or deny
  only, never a remembered grant; an ask becomes a form (choice, multiple choice, free text); a masked
  ask is never sent; deny, decline, cancel, a client error or an answer naming nothing offered keeps
  today's outcome. stdio asks during the call. The HTTP hosts keep no session state, so they ask only
  a client on the 2026-07-28 revision, through input-required rounds whose `requestState` is a
  single-use random token naming one parked call; a 2025-era HTTP client keeps the tool error.
  A call listens for prompts only while its own work drives the session, so a submission waiting
  in the queue never holds another caller's prompt that it cannot answer.
  Breaking for hand-written sessions: `IMcpTransportSession` now also requires `ISessionEvents`
  (`on`/`off`), `ISessionPromptResolution` (`resolvePermission`/`resolveAsk`) and
  `ISessionDriverAttribution` (`getActiveDriverId`), which `InteractiveSession` and the published
  test double already implement.

  `@robota-sdk/agent-interface-session` / `@robota-sdk/agent-session` / `@robota-sdk/agent-framework`:
  `ISessionRuntimeTools.invokeRuntimeTool` (and `Session.invokeRuntimeTool`) accept
  `options.permissionInteraction` and `options.driverId`. A direct call still denies a decision that
  would need a person, and finds no one to ask a question, unless its caller passes
  `permissionInteraction: 'interactive'`; then it asks the session's permission handler and its
  tools get the session's ask port. `InteractiveSession` makes `driverId` the active driver while
  the direct call runs, so a prompt the call raises carries it as `requesterDriverId`. With
  `askClient` on, an MCP call runs under its own `mcp:<n>` driver id; a submission made that way is
  attributed to it rather than to the owner.

  `@robota-sdk/agent-transport`: exports `permissionSummaryArgument`, the argument a person recognises
  a tool call by (`filePath` for the built-in file tools), for every transport that puts a permission
  request to a person in its own wire form.

  `@robota-sdk/agent-cli`: `mcp serve --ask-client` turns this on for whichever carrier the run serves.
- 26baaa9: **`@robota-sdk/agent-mcp` opens every MCP session through one `@modelcontextprotocol/client` 2.x client, for both protocol eras.**

  Legacy negotiation stays the default; `protocolVersion: '2026-07-28'` pins the same client to the
  modern era and never falls back to the legacy handshake. The hand-written stateless framing is gone,
  and so is the package's dependency on the `@modelcontextprotocol/sdk` 1.x runtime: the client and its
  schema package (`@modelcontextprotocol/client`, `@modelcontextprotocol/core`) are now the package's
  dependencies, and the 1.x SDK remains only as a test dependency for legacy-era fixture servers. The
  guarantees are unchanged and still tested: an unsupported result (`input_required`, an unknown result
  type) closes the carrier and is never replayed (no client input is offered, so the SDK's automatic
  input round stays off), and the receive bound, redirect refusal, pinned sockets, authenticated retry,
  trace propagation and stdio authority live in the package's own transport and fetch wrappers as before.

  Two behaviors change on the pinned 2026-07-28 era, both following the official client:

  - A result that omits `resultType` is refused (`invalid-tool-result` for a tool call) instead of being
    treated as complete. The tolerance served peers that predate the discriminator, which legacy
    negotiation serves.
  - An invalid freshness hint on `server/discover` (`ttlMs` negative or fractional, `cacheScope` unknown)
    is read as the safest value (`ttlMs` 0, `cacheScope` private) instead of rejecting the server. List
    pages and resource reads with an invalid hint are still refused.
  - An `input_required` result that carries neither `inputRequests` nor `requestState` is refused as
    `invalid-tool-result` rather than reported as `input_required`; either way the carrier closes and
    nothing is replayed.

  Against a real 2026-07-28 host the pinned path now also sends the body-derived request headers the
  revision requires (`Mcp-Method`, `Mcp-Name`), which the hand-written framing did not; a headers helper
  may no longer set either, as it already could not set the other headers the transport owns. A pinned
  server that answers the discovery probe with a non-protocol HTTP error (a 404 page) is reported as a
  failed startup carrying that status, not as a server lacking the revision. On the legacy era
  `structuredContent` is still checked against the tool's declared `outputSchema`: the schema the latest
  discovery saw travels with each call, since the SDK's own source for it is the aggregating `listTools`
  cache that per-page discovery never fills.

  `@robota-sdk/agent-cli` adds `@modelcontextprotocol/client` and `@modelcontextprotocol/core` to its
  external `dependencies`, and with them `@modelcontextprotocol/server` and `@modelcontextprotocol/node`,
  which its bundled MCP serve path already imported but the bundle inlined: with `core` external, the
  server must resolve the one `core` it pins. It keeps the 1.x SDK, which
  `@robota-sdk/agent-transport-mcp`'s stdio server still uses, and its import-boundary test now names
  every `@modelcontextprotocol` package.
- b4c2572: **`@robota-sdk/agent-transport-mcp` serves stdio from `@modelcontextprotocol/server` 2.x, and the 1.x `@modelcontextprotocol/sdk` leaves the repository's runtime dependencies.**

  The stdio server (`createAgentMcpServer`, `createMcpTransport`) now builds on the same v2 server
  package the HTTP hosts already use, through its `/stdio` carrier; the catalog is validated with the
  SDK's own `Tool` validator, so the HTTP hosts no longer re-serialize it at the SDK boundary. Client-
  visible behavior is unchanged: the same tools, submission extension, admission, turn correlation and
  error results, negotiated through the legacy `initialize` handshake as before. `createAgentMcpServer`
  returns the v2 `Server` type; a consumer wiring its own carrier imports `StdioServerTransport` from
  `@modelcontextprotocol/server/stdio`. The stdio connection is stateful, so the server can send
  server-to-client requests such as `elicitInput` to a client that declares the capability (tested).
  Two carrier details follow the v2 stdio transport: a single frame over 10 MiB now fails the stdio
  carrier instead of being buffered without bound (the HTTP carriers already cap a body at 1 MiB), and
  a line that is not JSON is skipped instead of failing the carrier. A malformed `tools/call` request
  or result is answered with the SDK's invalid-params error, and an invalid catalog entry is reported
  as `Invalid MCP tool: <path>: <reason>` instead of the 1.x validator's own text.

  `@robota-sdk/agent-cli` drops `@modelcontextprotocol/sdk` from its external `dependencies`; nothing
  in its bundle imports it any more. The 1.x SDK remains only as a test dependency of
  `@robota-sdk/agent-mcp`, for its legacy-era fixture host.
- 115e104: **A command's caller can cancel what a skill command starts, including while the skill is prepared.**

  `ISessionCommands.executeCommand` takes an optional trailing `{ signal }`. For a skill command it
  reaches the turn the skill submits or the fork it runs, and the work before them: a cancel stops the
  skill's activation before or after its shell expressions (once they start, all of them run to the
  end), refuses a turn not yet started and interrupts one that is, and stops a fork. A command cancelled this way
  rejects with the signal's reason whichever step the cancel reached, and a cancelled fork is not
  recorded as an error. Before, a cancel that landed before the skill submitted its turn found nothing
  for `abort()` to stop, and the turn then ran; a fork skill run as a command ignored the cancel. A
  command that starts neither a turn nor a fork ignores the signal; every existing call keeps its shape.

  A fork skill now receives the signal of whatever runs it, so a fork the model starts inside a turn
  stops when that turn is aborted instead of running on.

  `robota acp` hands each `/command` prompt's signal to the command, so `session/cancel` stops a skill
  command's turn or fork even when it lands before the turn has started.

## 3.0.0-beta.94
### Minor Changes

- e706b43: Live telemetry can name its spans with the OpenTelemetry GenAI semantic conventions. Set
  `PRODUCT_TELEMETRY_SEMCONV` to `gen_ai` to export `invoke_agent`, `chat {model}` (client) and
  `execute_tool {tool}` spans with `gen_ai.*` attributes, keeping Robota-only facts as `agent.*`; or to
  `gen_ai/dup` to emit both attribute sets while dashboards move. The default, `agent`, exports exactly
  the spans it did before. An unknown value, or the setting while neither traces nor metrics are exported,
  refuses startup. Console traces under a GenAI mode print the same projected spans.

  The live prompt trace now carries each tool body's name (the session's tool-body observation includes it
  and the framework's live projection passes a label-safe name through); it reaches spans only under a
  GenAI mode and is never written to session history.
- ccff111: Live telemetry can name its metrics with the OpenTelemetry GenAI semantic conventions. With
  `PRODUCT_TELEMETRY_SEMCONV` set to `gen_ai`, the metrics export the `gen_ai.client.inference.*`
  duration, token-usage and per-call token histograms, `gen_ai.execute_tool.duration` and
  `gen_ai.invoke_agent.*` duration and call counts, and drop only `agent.provider.input_tokens` and
  `agent.provider.output_tokens`, which the GenAI usage counters replace exactly. `gen_ai/dup` exports
  every `agent.*` metric and the GenAI ones. The default, `agent`, exports exactly the metrics it did
  before. Provider- and tool-derived GenAI metrics are exported only when no such child was omitted, and
  usage that was not received is recorded as 0 under the `unknown` modality, as the conventions specify.
  The GenAI metrics carry the requested model as those conventions require, and their inference points
  also take the `agent.provider.id` and `agent.model.id` labels under the same
  `PRODUCT_TELEMETRY_METRIC_ATTRIBUTES` opt-ins as the `agent.*` metrics (the model only in `gen_ai/dup`),
  so a provider split of token totals survives the dropped counters. `PRODUCT_TELEMETRY_SEMCONV` now applies to
  traces and metrics, and is refused only when neither is exported over otlp or console. Console metrics
  print the same projection.

  `@robota-sdk/agent-telemetry-otel` adds `projectLivePromptMetricSamples`, which maps a live prompt trace
  batch onto those GenAI metrics as plain, SDK-free samples with the recommended bucket boundaries, so
  every host names and measures the same facts the same way. Its inference samples keep the label-safe
  `agent.provider.id`, and `agent.model.id` in `gen_ai/dup`, as the provider span does.

### Patch Changes

- The E2B hosted executor passes `--` before the mode when it sets private permissions on restored conversation files and their directory, so the commands also run on BSD/macOS `chmod`.

## 3.0.0-beta.93
### Minor Changes

- c402d98: Expose a separate product-bound CLI entry and desktop/native host helpers for npm-only consumer applications. Publish the product configuration and browser client contracts needed by those applications.

### Patch Changes

- 8ee9265: Publish the generic organization canonical JSON and resource budget contracts. Move the operator-owned authority implementation behind a private host package; the CLI continues to bundle its hosted behavior.
- 0f15760: Withhold runtime transport credentials and telemetry exporter settings from commands started with a captured environment, including skill preprocessing. Preserve runtime authentication, telemetry export, product identity and explicit provider credential opt-ins.

## 3.0.0-beta.92
### Patch Changes

- Local OpenAI-compatible servers can be set up without saving a placeholder API key. Explicit credentials and environment references remain effective for authenticated servers and connection tests. Optional credentials are managed through the user-only provider edit command.

## 3.0.0-beta.91
### Patch Changes

- dfde075: Generated products can select a CLI package binary, version and build label, native host entry and artifact name, and desktop identity. Artifact metadata records the source version and provenance. Clean-tree generation copies only the committed source tree, while the built-in desktop remains packageable without generation.
- cf4fff8: Generated products can declare home-relative operational defaults and choose shared user/project settings sources. Installed artifacts scope ambient canonical variables to their product identity before file selection and child execution. Use matching PRODUCT_ID with canonical overrides or product-prefixed aliases.

  The public startCliEntry function installs the complete CLI diagnostics and crash policy while preserving startCli worker dispatch. Diagnostics use the configured CLI name; headless Restricted runs report ignored project settings and trust refusals name the full product command.
- bad976f: Persist turn and tool intent before effects, restore interrupted calls with unknown outcomes, reap owned foreground shell groups after owner death, and prune proven dead peer announcements.

## 3.0.0-beta.90
### Minor Changes

- 7116367: Credentials the runtime holds for itself no longer reach the commands it runs.

  - `agent-cli` — once a workspace's settings are admitted, every variable a provider profile or
    definition names as its credential (`$ENV:` references, and defaults such as `OPENAI_API_KEY`)
    leaves the process environment, so tools, hooks, background shells, a skill's `!` commands and
    the environment an MCP header helper inherits no longer carry it, a hosted worker's broker token
    included (a variable an MCP definition references explicitly still resolves); the provider keeps
    authenticating from the startup snapshot. A user or managed settings layer can let
    commands see one with `"commandEnvAllow": ["NAME"]`; project settings cannot. With the OS sandbox
    on, confined commands can no longer read `settings.json`, `credentials/`, `mcp-credentials/` or
    `remote-host-identity.json` under the user state directory. **Behavior change:** a command that
    relied on inheriting a provider key now needs the opt-in, and a host embedding `startCli` finds
    those variables gone from its own `process.env` afterwards — a later in-process call must pass them
    in its `environment`.
  - `agent-framework` — the settings schema gains `commandEnvAllow`; `checkSettingsDocument` and
    `buildProviderProfilesSnapshot` take an optional environment map to resolve `$ENV:` references
    against instead of the live process environment.
  - `agent-command` — provider startup checks credentials against the host's environment snapshot.
  - `agent-tools` — `OsSandboxClient` takes `hiddenPaths`, always hidden from confined commands and
    not changeable by sandbox settings.
  - `agent-subagent-runner` — a child-process subagent removes its provider credential variable from
    its own environment once its provider is built, unless the start payload says the owner opted it in
    (`keepProviderCredential`).
  - `dag-node-instant-node` — prompt nodes accept an env resolver (`createPromptBackedNodeDefinition`'s
    third argument, `rehydrateInstantNode`'s `resolveEnv`) for their `$ENV:` credential default.
  - `agent-command-workflows` — `/workflows create` and `/workflows run` resolve prompt-node credentials
    from the host's environment snapshot.

### Patch Changes

- 5bb675a: Provider commands check a profile's `$ENV:` or default credential against the host's environment snapshot, so `/provider switch`, `/provider test`, `/provider add`, `/provider edit` and a cross-profile `/model` keep working while the runtime withholds its own credentials from `process.env`.

  - `IProviderCommandModuleOptions` takes an optional `env`, and `createDefaultCommandModules` takes `providerEnvironment`. The CLI passes its startup snapshot.
  - The git that isolated subagents run, and so the repository's hooks, now get the command environment instead of the full snapshot.

## 3.0.0-beta.89
### Minor Changes

- 3427887: `--serve --http-port` can serve the agent HTTP API as an OAuth resource server: with `--http-public-url`, `--oauth-issuer`, `--oauth-scopes` and `--oauth-allowed-subjects` (plus optional `--http-host` and `--trusted-proxy`) it may bind a non-loopback address and admits access tokens through the same shared resource-server gate as `mcp serve`. Without them it stays loopback with the `PRODUCT_HTTP_TOKEN` bearer.

  The refusal answer shared by both resource-server carriers (503 for unavailable issuer keys, uncounted; counted challenge otherwise) is now `refuseAccessToken` in `@robota-sdk/agent-transport/node`.

### Patch Changes

- ca44ac6: HTTP clients can now receive and answer permission and ask prompts. `POST /submit` with `receivePrompts: true` streams `permission_request`, `ask_request` and `prompt_resolved`. `GET /prompts` lists the prompts still open, so a client that attaches later can see them, and `POST /prompts/:id` answers one; an id that is not open returns 404, and an answer the session did not take returns 409. Clients that omit `receivePrompts` see no change. `IHttpTransportSession` now also requires `resolvePermission` and `resolveAsk`, which `InteractiveSession` already implements. The `--serve --http-port` API gains these routes as well.

## 3.0.0-beta.88

### Minor Changes

- b96b81a: `--serve --http-port <port>` also serves the agent HTTP API on `127.0.0.1:<port>`, so other
  applications and services can submit a prompt and stream its result over SSE, run a slash command,
  abort and read the conversation without a Robota client library. Requests are admitted by the
  bearer in `PRODUCT_HTTP_TOKEN` (at least 32 characters), which the runtime removes from its
  environment before any command runs; the API binds loopback only and is reached from elsewhere
  through the operator's own proxy. `--http-port` keeps its `mcp serve` meaning.

### Patch Changes

- 853e585: Print mode (`-p`, `--goal`) waits for stdout and stderr to flush before exiting, so a result larger than the pipe buffer is no longer cut off when stdout is a pipe on macOS (for example `-p /help --output-format json`).

## 3.0.0-beta.87

### Minor Changes

- 7d9cc66: Preserve an explicitly supplied host tool scheduling policy through session assembly and CLI presentation modes, retaining permission admission and conservative handling of undeclared resources.

### Patch Changes

- 66af868: Restore portable default startup for generated Robota artifacts while preserving explicit product selection and immutable identity. Keep shared product configuration internal because existing SDK and CLI artifacts bundle its implementation and types.
- Release the migrated Robota product with its public SDK namespace, robota command, compatible SDK exports, internal product configuration, and verified CLI startup and delivery corrections.
- 7d9cc66: Expose declarative contribution descriptors for installed bundles and resolved MCP sources,
  including source generations, host capability requirements and compatibility diagnostics.
  Revalidate MCP approval, source identity and workspace trust before new dispatch, preserving
  outcomes of calls already started and refusing retained tools after shutdown.
- 7d9cc66: Resume hosted conversations in freshly provisioned workers using verified checkpoint records while rebuilding current prompts, policy and execution state.
- 7d9cc66: Load declared JSON and inline bundle MCP configurations with selected-source containment, ordered whole-server replacement and file provenance. Route packaged servers through normal CLI/app MCP startup with namespaced identities, existing trust/approval/authority gates, disable overlays and value-free compatibility diagnostics.
- 7d9cc66: Add owner-side clean E2B worker provisioning and verified filesystem recovery with fresh identity and epoch, explicit failure reconciliation, and no paused-memory execution fallback.
- 7d9cc66: Add owner-hosted organization control and OpenAI-wire gateway composition with anchored authority, mandatory verified audit, durable effect reservations, provider inventory cleanup and private content receipts. OpenAI profiles can opt into operation identities preserved across SDK retries.
- 7d9cc66: Load external name-only plugin manifests without inventing optional metadata. Select the recorded
  installed source instead of the lexically last cached directory, refusing invalid, missing or
  ambiguous revisions. Check the installed identity as well as the manifest name for disablement.
- 7d9cc66: Pass the child execution root and restored sandbox to hook composition. The stock CLI explicitly refuses command and HTTP hooks for separate task workers whose hook capabilities are unavailable, instead of executing those hooks on the host.
- 7d9cc66: Connect explicitly selected stateless MCP servers through product startup. Preserve and expose the selected protocol, bind activation approval to it, refuse unsupported selections, and report unavailable protocol capabilities without widening process or network authority.
- 7d9cc66: Add explicit MCP Skills selection, bounded supervisor access and persistent host content consent.
  Users can inspect verified instructions, approve the exact content fingerprint and withdraw consent;
  models can discover metadata only. Consent stays separate from server admission and model-turn activation.
- 7d9cc66: Route discovered MCP Skills through the shared skill command runtime with lazy verified content, source-bound invocation names, current user consent and execution-owned activation cleanup. Keep remote shell expressions inert and defer queued user skill reads until their own turn executes.
- 7d9cc66: Connect the desktop to an owner-bound remote task through scoped TLS credentials, durable replay protection, current company authority and a separate native operator approval channel. Keep remote credentials and local filesystem capabilities outside the renderer's remote task connection.
- 7d9cc66: Reconstruct visible session history from verified hosted conversation checkpoints without importing old system messages or execution events.
- 7d9cc66: Retain an owner shutdown signal received while a served runtime initializes, and release its signal handlers when the run settles.
- 7d9cc66: Require hosted admission protocol v2 with signed root-task ownership. Add a pinned E2B SDK connector that checks admitted worker ownership and network configuration before connecting, keeps management credentials outside task operations, and retains provider teardown failures.
- 7d9cc66: Expose verified skill supporting resources only within their owning turn or fork, using the current host consent and manifest.
- 7d9cc66: Run the stock hosted CLI inside an admitted E2B task worker with broker-signed scoped access, pinned worker artifacts, runtime-owned input/output and provider cleanup.
- 7d9cc66: Observe scheduler queue intervals separately from pre-dispatch admission, permission and tool work.
  Preserve valid duration totals when live trace detail is bounded, reporting invalid evidence explicitly
  through content-free console and OTLP traces without altering dispatch, recovery or settlement.
- 7d9cc66: Require version-3 hosted admission with broker-signed cumulative usage and owner-selected runtime ceilings. Collect accounting before dispatch, on refresh and at completion; stop and release owned execution when accounting or limits fail. Operator deployments and issuers must migrate from version 2.

  Connect authenticated runtime loopback clients to the stock hosted worker daemon through owned provider command streams. Hosted serve requires a private owner-selected ingress configuration and uses a separate worker launch token; stop closes clients and the listener before cleanup settles.

## 3.0.0-beta.86

### Patch Changes

- 44bd221: Allow the desktop CLI to start and reconnect to its workspace daemon on Windows using private storage and a native local control pipe that verifies process ownership.

## 3.0.0-beta.85

### Minor Changes

- db35dcd: MCP approvals now outlive the process, and an approval takes effect at once. The `__PRODUCT_CLI_NAME__` CLI keeps
  activation decisions in `$PRODUCT_USER_STATE_DIR/mcp-approvals.json` (owner-only) unless the host passes its own
  `mcpApprovalStore`, so an approved server connects at later starts until its definition changes.
  `/mcp approve <server>` now also connects the server in the running session, the way `/mcp reload`
  does, instead of waiting for a restart. A remote server without OAuth therefore connects once
  approved; stdio servers still need a host-supplied authority.

### Patch Changes

- 193a0bc: `${CLAUDE_SKILL_DIR}` in a skill expands to the absolute folder its `SKILL.md` is in; it used to expand to an empty string. A skill's `` !`command` `` gets `CLAUDE_SKILL_DIR` and `CLAUDE_SESSION_ID` in its environment, so the shell expands them there too (`TShellExecFn` takes an optional `env`). Skills from host folders and a trusted project carry the folder, and bundle-plugin skills and commands record theirs. `ICommand` gains `skillDirectory`, and `IContributionSource` an optional `locate()` that names the absolute path of a root-relative one.
- 3cfd5b9: Words after `--` are the prompt, never a subcommand or a flag. `__PRODUCT_CLI_NAME__ -p -- init` used to run `__PRODUCT_CLI_NAME__ init` (and `eval`, `user-local` or `mcp` likewise ran or refused as those commands), and a prompt spelling `--attach`, `--safe-mode` or `--restricted-workspace` acted as that flag; now each is sent to the model as text. A subcommand or flag given before `--` works as before.
- 4cee6fb: Report unsupported MCP transports at startup and reload instead of silently skipping them,
  and distinguish plugin MCP declaration inspection from a runtime connection.
- 3ab2eca: - External presets accept every permission mode a session does, `auto` included; `auto` used to fail validation.
  - `createDagFramework({ ports: { costMeta } })` wires cost-metadata management; without it cost operations still report that they are unsupported.
  - `startCli()` runs the subagent worker when a subagent starts the embedder's entry script again, as the `__PRODUCT_CLI_NAME__` executable already did; an embedded CLI used to start a second CLI there.
  - The provider `executor` option docs no longer import a `RemoteExecutor` that does not exist, and `IRemoteExecutorConfig` is marked deprecated: nothing implements a remote executor.

## 3.0.0-beta.84

### Minor Changes

- e8d70ac: A first run finds a provider, instead of a dead end. `__PRODUCT_CLI_NAME__ --serve` (and the daemon it starts) no
  longer refuses when no provider is configured: it starts in setup mode, and the GUI's conversation area
  shows a "Connect a model provider to start" panel with a "Set up provider" button in place of the
  composer. Answering it configures and swaps in the first provider live, with no restart. A startup
  failure now says why — `__PRODUCT_CLI_NAME__ daemon start --json` and the desktop app's fatal screen report the
  child's own reason instead of a generic "readiness channel closed", and the fatal screen gets a Try
  again button. `trust status --json` and the desktop trust dialog list only sources whose state trust
  would actually change, instead of naming one this platform could not determine; the dialog shows one
  sentence and a collapsed Details section. `__PRODUCT_CLI_NAME__ --serve --open` in an untrusted folder now asks at
  the terminal (trust it, start Restricted, or quit) when someone is there to ask, instead of refusing
  outright.

### Patch Changes

- 7e87bb2: A front end with a person in front can ask about an untrusted folder instead of being refused.
  `__PRODUCT_CLI_NAME__ trust status --json` reports the folder's trust state, whether a person can be asked, and
  what trust would load. `__PRODUCT_CLI_NAME__ daemon start --restricted-workspace` starts the daemon Restricted in a
  folder that is not trusted yet, the choice that person made. A daemon reports whether it runs
  Restricted: a Restricted start never reuses one with the project's configuration, and a plain start
  in a folder trusted since never reuses a Restricted one; both refuse and name `__PRODUCT_CLI_NAME__ daemon stop`. `pnpm gui:dev` asks at its terminal: trust the folder, start
  Restricted, or quit.
- 4f35721: Starting a session from `__PRODUCT_CLI_NAME__ session view` in a folder that is not trusted asks what to do
  instead of failing. The question names the folder and lists what trust would load. The choices are
  `y` to trust the folder and start, `r` to start it Restricted, and `n` to cancel. A Restricted answer
  holds even if the folder was trusted meanwhile. Before, the view showed only "Start failed".

  - `agent-cli` (patch):
    - A background session started Restricted runs with `--restricted-workspace`.
    - A headless start that asked to run Restricted is no longer refused for want of trust, the same
      as `--safe-mode`.
  - `agent-ui-terminal` (minor): the session view takes `startTrustQuestion`, which returns the
    folder and what trust would load (`ISupervisedStartTrustQuestion`). `onStart` receives the person's
    choice (`TSupervisedStartTrustChoice`).

- 4ee9596: Starting a new TUI session in an untrusted repository asks whether to trust the folder. Before, the
  TUI started Restricted without saying so, and the project's settings, hooks, skills and MCP servers
  were silently missing. The question comes before anything from the project is loaded and lists what
  trust would load. A yes records the grant and starts normally. A no starts Restricted and asks again
  next time. If the grant cannot be recorded, it says so and starts Restricted.

  It is not asked:

  - when resuming or continuing a session, which stays in the store it was saved in;
  - for setup commands (`init`, `--configure`, `--configure-provider`, `--set-current`);
  - with `--safe-mode`, or after a `/cd` into a Restricted folder;
  - without a terminal;
  - in a directory outside Git.

- 12a5b15: CLI fixes from the docs-refresh findings (#3275):

  - `__PRODUCT_CLI_NAME__ trust revoke` exits 0 when the revoke succeeds.
  - `__PRODUCT_DISPLAY_NAME__ <subcommand> --help` prints that subcommand's help instead of running it, refusing an unknown option, or starting the terminal UI; commands with fuller help of their own (`usage`, `session list|view|attach`) keep printing it, and `__PRODUCT_CLI_NAME__ mcp serve --help` prints to stdout.
  - `__PRODUCT_CLI_NAME__ --help` lists every option the parser accepts (`--goal`, `--goal-max-iterations`, `--provider`, `--set-current`, `--type`, `--base-url`, `--api-key`, `--api-key-env`, `--settings-scope`, `--session-log`, `--serve`, `--restricted-workspace`, `--disable-update-check`), `--effort` lists `none` and `minimal`, and `--bare` is described as what it does: print mode without instruction files or plugins.
  - `__PRODUCT_CLI_NAME__ session start --background --restricted-workspace` starts a background session Restricted, as the headless trust refusal already suggested.
  - `__PRODUCT_DISPLAY_NAME__ "prompt"` opens the terminal UI with the prompt typed in, not yet sent.

- 29486da: A lost connection no longer drops a typed message or takes the person out of their session. While the
  transport is not `connected`, the composer keeps its draft and Send explains why it cannot submit
  ("Not connected"). A banner above the conversation — never a full-screen replacement — says "Connection
  lost. Reconnecting…" while retries continue, and once they give up either offers a working Reconnect
  (a host that can restart the runtime) or says how to reopen the page (a browser served by
  `__PRODUCT_CLI_NAME__ --serve --open`). A desktop Reconnect remembers the session the person was in and returns to it
  once the restart's reload reconnects.

## 3.0.0-beta.83

### Minor Changes

- 3c81769: A supervised session accepts attach connections on its control socket.

  - A terminal of the same user sends `{"command":"attach","id","generation","mode":"drive"|"observe","protocol":1}`.
    The session compares the generation with its own. It refuses another generation, an unknown mode or
    protocol, or a fifth concurrent attach. Otherwise it answers `{"status":"attached","driverId":"attach:<n>"}`
    and carries the ordinary session protocol as newline-delimited JSON on the same connection.
  - The driver id is assigned by the session and a client-sent one is ignored. Turns submitted from an
    attached terminal are attributed to it and counted under the new `attach` usage surface.
  - `drive` sends prompts and answers the session's questions under the usual co-drive rules. `observe`
    is read-only and never counts as a surface that can answer, so an unattended session still denies
    its prompts at once.
  - Detaching or crashing ends only that connection: a turn in progress keeps running, a prompt no other
    surface can answer is denied, and the session returns to its unattached posture. A reader that falls
    1 MiB behind is disconnected, and an oversize frame closes only its own connection. Stopping the
    session ends attached connections with it.
  - Commands from an attached terminal carry the remote origin, so pairing, revoking and reading the
    pairing link stay refused. An attached terminal is never an operator approver; supervised sessions
    keep refusing mesh connections that need one.
  - A client may send its first frames in the same write as the handshake; only the handshake line
    itself is held to the control endpoint's line limit.
  - `agent-framework`: the surface a turn was submitted on now reaches its usage observation. It was
    dropped before, so remote-control turns were counted as `unknown`.
  - The terminal client (`__PRODUCT_CLI_NAME__ session attach`) and the view keys come separately.

- 617b795: `__PRODUCT_CLI_NAME__ session attach <id> [--observe]` puts this terminal on a live supervised session.

  - It asks first, on the controlling terminal, naming the session and the role: drive (send prompts,
    answer its questions) or observe (read only). The yes holds only for the process start it named: if
    the session restarted meanwhile, the attach is refused.
  - It needs an interactive terminal. Without one (a script, or an agent running shell commands) it is
    refused and prints the command for the user to run. It is not available as a slash command or a
    model tool.
  - The terminal view shows the conversation so far, then follows the session live: streaming replies,
    tools, other terminals' prompts, queued input and questions. In drive mode it sends prompts and
    `/commands` and answers permission prompts and questions; a question answered on another surface is
    dismissed. Observe mode is labelled read-only and sends nothing but reads.
  - `/exit`, `/quit`, Ctrl-C and Ctrl-] detach. Nothing is sent to the session, so its turn continues and
    it keeps running; stop it with `__PRODUCT_CLI_NAME__ session stop` or from `__PRODUCT_CLI_NAME__ session view`.
  - The attached terminal is the full terminal UI (`renderAttachedApp` in `agent-ui-terminal`).
  - A handshake from a connection that already closed no longer holds one of the session's attach slots.

- 724fabb: External-event grants are given at start, carried exactly to a background session, listed without their
  principal, and revoked by the owner.

  - `agent-framework` (breaking) — `openExternalEventSource` and `ExternalEventIngress.open` take only
    `{ grant, audit? }`: the session builds each grant's verifier from `grant.verifier` with the
    `externalEventVerifierFactory` its host passed when the session was built (without one, no grant opens), and an
    open that supplies a verifier or a factory is refused. `IExternalEventSource.revoke()` stops the grant's queued and running turns,
    refuses its later events as `grant-revoked`, and keeps the label from being opened again. A submission the
    session refuses is `shutting-down` only while it shuts down, and `session-unavailable` otherwise. New command
    host adapter `externalEvents` (`ICommandExternalEventsAdapter`).
  - `agent-ui-terminal` — forwards `externalEventVerifierFactory` from the render options to the session.
  - `agent-interface-transport` — `TExternalEventRefusal` gains `session-unavailable`.
  - `agent-command` — `/events` lists the session's grants (label, principal kind, state, counts) and
    `/events revoke <grant-id>` withdraws one. User-only.
  - `agent-cli` — a grant file (`grantId`, `issuer`, `resource` ending in `/events/<grantId>`, exactly one of
    `subject` or `client`, `scopes`, optional `algorithms` and `rate`) is validated before anything starts, with a
    reason that names the grant and no configured value. `__PRODUCT_CLI_NAME__ --external-event-grant <file>` (TUI) and
    `__PRODUCT_CLI_NAME__ session start --background --external-event-grant <file>` open every grant or fail the start; a
    background session receives its grants through a private file, opens them before it reports ready, and the
    launcher refuses a readiness that names other grants. `__PRODUCT_CLI_NAME__ session events list <id> [--json]` and
    `__PRODUCT_CLI_NAME__ session events revoke <id> <grant-id>` work over the generation-bound control socket, and
    `__PRODUCT_CLI_NAME__ session list --format json` shows each grant's counts. The retired `--external-event-allow` now points
    at `--external-event-grant`.

- d877de2: External events arrive over HTTP: `POST <public-url>/events/<grant-id>`, on a loopback port behind the owner's own
  HTTPS proxy or tunnel.

  - `agent-transport` — `./node` exports the resource-server gate every token-admitted HTTP carrier shares:
    `createBearerResourceServer` (Host and Origin checked against the public URL, trusted-proxy `X-Forwarded-For`,
    a failure-only throttle per address, coarse address classes), `describeProtectedResource` (RFC 9728 metadata
    path and body, RFC 6750 challenges), `serveProtectedResourceMetadata`, `refuseBearerToken` and
    `parsePublicHttpsUrl`.
  - `agent-transport-mcp` — the remote MCP gate is composed from that shared gate; its answers are unchanged.
  - `agent-cli` — each grant is its own endpoint and audience (its resource is `<public-url>/events/<grant-id>`).
    An admitted event answers `202 {"turnId"}`; refusals have an empty body: 401 with the `invalid_token` or
    missing-token challenge, 403 `insufficient_scope` or a revoked grant, 400 a malformed event, 404 an unknown
    grant, 413 a body over 16 KiB, 429 over the grant's rate or the address's failure budget, 503 when the issuer
    or the session cannot take it. `--external-event-port <port>` (required with grants) and
    `--external-event-trusted-proxy <ip>` work on the TUI and on `__PRODUCT_CLI_NAME__ session start --background`. A background
    session writes an owner-only, bounded JSONL trail of refusals and settlements under its supervised directory;
    the TUI reports them on one line each.

- 0d78a17: An MCP server is no longer a carrier for external events: a server connection proves nothing about who wrote a
  message, and external events are now admitted only by a verified access token.

  - `agent-mcp` (breaking) — `MCP_EXTERNAL_EVENT_CAPABILITY`, `MCP_EXTERNAL_EVENT_METHOD`, `IMCPExternalEvent` and
    `TMCPExternalEventListener` are removed, as are `IMCPSession.externalEventsDeclared`,
    `IMCPSession.onExternalEvent`, `IMCPSession.onClose` and `MCPConnectionSupervisor.onExternalEvent`. A server
    that declares `com.__PRODUCT_DISPLAY_NAME__.external-event` or sends its notification is served as any other server and the
    notification is ignored. The `zod` dependency is dropped.
  - `agent-cli` (breaking) — `IMcpClientComposition.subscribeExternalEvent` and
    `IMcpServerConnection.onExternalEvent` are removed.

- bfe8ed5: An external event is admitted only by a bearer access token the session verifies itself, and its sender is the
  grant that token matched, never a name in the event.

  - `agent-interface-transport` — `IExternalEventGrant` (a label, an access-token verifier configuration that pins
    exactly one subject or client, the `message` kind, optional turn-rate windows), `IExternalEventDelivery` (the
    token and the event as a carrier received them), the closed `TExternalEventRefusal` set, `TExternalEventAdmission`
    and the content-free `TExternalEventAuditRecord`.
  - `agent-framework` (breaking) — `ExternalEventIngress.open` and `InteractiveSession.openExternalEventSource` take
    `{ grant, verifier, audit? }` instead of `{ id, allowedSenders, authenticate }`, and `receive` takes
    `{ token, event }`. A delivery is refused with a stable word when the token is missing or the verifier refuses
    it, when the token was already spent on an event (`jti`), when the event is malformed or oversize, or when the
    grant is over its rate; nothing refused reaches the queue. An admitted event is attributed
    `external:<grant>:<conversation>`, a payload display name appears in the envelope only as `claimed-name`, and the
    receipt (`TExternalEventReceipt`) answers at acceptance with the turn id. Every refusal and settlement is
    reported to the `audit` sink without content, conversation, name or token. `IAuthenticatedExternalEvent` and
    `IExternalEventReceipt` are removed.
  - `agent-cli` (breaking) — `--external-event-allow` is refused with the reason: a sender name relayed by an MCP
    server does not prove who sent an event.

- 1706d29: `__PRODUCT_CLI_NAME__ session view` attaches to and peeks at sessions.

  - `a` attaches to the selected session to drive it, and `p` peeks at it read-only. Both are offered, in
    the footer and in help, only on a row that is alive, controllable and verified. The view asks first,
    naming the role. The yes is held to the process start the row showed: if the session restarted or
    lost control meanwhile, the attach is refused. Detaching returns to the view, on the same row and
    grouping, without printing the screen-reader line again.
  - **Breaking:** opening a row's linked PR moves from `p` to `o`.
  - The attached view shows the keys for what is on screen: sending, answering a permission, or
    answering a question. With a screen reader it words every line ("Prompt from attach:2: …",
    "Tool started: …", "Permission needed: …") and uses no symbols.
  - Questions wait their turn: a second permission request or question no longer replaces the one on
    screen, and one settled elsewhere leaves the queue.
  - Line breaks inside pasted text become spaces instead of sending the text. In a masked answer they are
    dropped, so a copied key that ends with a line break is kept exactly.
  - `__PRODUCT_CLI_NAME__ session attach` accepts `--screen-reader` and `--no-screen-reader`.
  - The attach client closes a connection that sends more frames than it can hold before the view reads
    them.

- 28fa8a7: `/devices add` and `/devices join` enrol a new device into your devices.

  - On a device that holds the signing key, `/devices add` shows a one-time code on the terminal. It
    works once, for five minutes.
  - On the new device, `/devices join [name]` asks for the code on the terminal, creates the device's
    keys, and meets the other device through the signaling relay in
    `transports.webrtc.options.relayUrl`. Both devices need that setting.
  - The new device proves the code over the WebRTC connection's DTLS fingerprints before anything else
    crosses, so a relay in the middle cannot enrol anyone.
  - Both devices then show the same six digits, and both operators compare them and confirm. Someone
    who saw the code cannot choose the digits: the new device commits to its part before it sees the
    existing device's.
  - Only when both operators say yes does the existing device certify the new one and issue a new
    roster. The new device keeps its identity only once the chain it receives verifies.
  - A wrong, expired or already used code is refused. So is a code after a few failed attempts. When
    either operator declines, nothing is issued or kept.
  - The code appears only on the two terminals. It never reaches history, transcripts or the model. A
    code typed as a command argument is refused. Both commands stay user-only and refuse remote
    surfaces.
  - `agent-remote-pairing`: enrollment codes, the enrollment proof, the signed request with its
    commitment, the short authentication string and the frame decoder.
  - `agent-transport-webrtc`: `dialEnrollment` and `listenForEnrollment` provide a data channel bound to
    the negotiated fingerprints.

- 4f49d14: The device mesh can be turned on, and `/peers`, `/handoff` and `/devices` reach the user's other devices.

  - New user setting `transports.mesh.enabled` (default `false`). When it is `true`, an interactive
    session opens the device mesh at startup and closes it on exit. Only the user settings count; a
    project's settings cannot turn it on. Print and serve runs never open it, and a device without an
    identity is told to run `/devices init`. Only one session of a device opens it at a time; another
    session on the same device says so in `/devices` and links nothing.
  - By default a linked device may send messages, files and sessions. Each file and each session still
    waits for the operator's yes on this machine's terminal; with no terminal the answer is no.
    Delegating, observing and driving stay off unless `transports.mesh.options.capabilities` lists
    them.
  - A message from a linked device arrives like one from a session on this host: a peer turn with no
    authority, attributed to the device the handshake proved, under the same rate limit and
    conversation limits.
  - `/peers` lists linked devices beside the sessions on this host; `/peers send` and
    `/peers send-file` take a device id. `/handoff` lists linked devices and pushes the session to one.
    Files arrive in the usual place aside, and sessions are saved without starting.
  - `/devices` shows whether the mesh is on, how this device finds the others, and which are linked.
  - The mesh uses the relay at `transports.webrtc.options.relayUrl` when one is set. Without one it
    finds devices on the local network and over the public ways in `transports.mesh.options`.
  - `/peers`, `/handoff` and `/devices` stay user-only. Their descriptions tell the model they cover
    linked devices.
  - `agent-framework`: the `/peers` port can list linked devices (`listDevices`, `ILinkedDeviceSummary`).
  - `agent-command`: the `/devices` port can report the mesh (`meshStatus`, `IDevicesMeshStatus`).

- 963a4e0: Where no direct path joins two of one user's devices, a TURN relay on one of the user's own devices carries the
  connection.

  - `agent-transport-webrtc` — `TurnServer`, a pure-JavaScript TURN server over UDP (Allocate, Refresh,
    CreatePermission, ChannelBind, Send/Data indications, ChannelData, long-term credentials) with quotas for
    allocations per owner and in all, relayed bytes per second per owner, and allocation lifetime, and an optional
    relayed-port range for a relay behind a NAT. Only what MESSAGE-INTEGRITY covers is read. Requests nobody has
    authenticated are answered at a limited rate (per source and in all) and never with more bytes than they
    carried, and forwarding into private ranges can be turned off (`allowPrivatePeers`). `MeshTurnRelay` runs it
    for the devices of the roster: each pair derives a short-lived credential of its own (`meshRelayCredential`), a
    device the lists drop or revoke can no longer allocate and loses its allocations. `DeviceMeshNode` takes
    `relays` (the relays paired devices advertise, then configured TURN servers, and `relayOnly`) and
    `relayServer`; a connection that needs a relay and has none is refused with `MeshRelayNeededError`, which says
    why a relay was needed and carries the direct attempt's failure. `MeshDht` publishes this device's relay
    endpoints in the sealed hints records (`relayEndpoints`) and reads the peers' (`relayAdverts`). DTLS stays end
    to end; the relay only forwards it.
  - `agent-remote-pairing` — the pair rendezvous derives a `relay-user` tag and `relayPassword`, the relay
    credential's password for one direction and username.
  - `agent-cli` — `transports.mesh.options` takes `relay` (`serve`, `port`, `host`, `publicAddress`, `relayPorts`,
    `allowPrivatePeers`), `turnServers` and `relayOnly`. When the mesh is on, the session's mesh runs the relay,
    advertises it to paired devices only, and uses the fallback order; `/devices` names the relays, and a device
    that needs a relay is reported once with why. Running a relay, or relay-only without TURN servers, needs the
    DHT or pkarr relays, which carry a relay's address to the other devices; a setting that could not work is
    refused, naming it.

- 7b72344: Every client can offer the session's commands and skills and show its status. The GUI uses them as a
  desktop-style composer.

  - `agent-interface-session` is **`major` because `IInteractiveSession` gains required members**:
    `ISessionCommands.listSkills()` and a `statusRead` capability, `getStatusSnapshot()`. The snapshot
    holds session, model, permission mode, effort, context and goal. An external implementation stops
    compiling until it adds both.
  - `agent-transport` is **`major` for the same reason on `IProtocolSession`**. It also gains the wire
    messages `get-commands` → `commands` and `get-status` → `session_status`. Both are reads that the
    observe role may send.
  - `agent-interface-command` gains `ICommandSkillListEntry`, moved from `agent-framework`, which
    re-exports it unchanged.
  - `agent-ui-web` is **`major` because its state changes shape**:
    - A command's outcome and a finished turn's tool calls are now conversation entries: `messages` is
      `TConversationEntry[]`.
    - The `uiIntentNotices` list, `dismissUiIntentNotice`, `applyUiIntentEvent`,
      `removeUiIntentNotice` and `IUiIntentNotice` are removed. An intent now answers with an info
      line in the conversation.
    - Session notices keep only `session-error` and `protocol-error`.
    - The state gains `commandCatalog` and `sessionStatus`.
  - `agent-command` registers `/theme` and `/keybindings` even without a terminal. They then answer
    that they belong to the __PRODUCT_DISPLAY_NAME__ terminal, instead of being unknown.
  - `agent-framework`:
    - `InteractiveSession.getStatusSnapshot()`.
    - The main-thread row previews the last chat message instead of the last record's type.
  - `agent-cli` serves the full GUI web app, renamed from `agent-cli-web` to `agent-gui-web`, on
    `__PRODUCT_CLI_NAME__ --serve --open`.

- 9ecffed: `__PRODUCT_CLI_NAME__ daemon start | status | stop | unlock` runs one long-lived runtime per workspace for clients to attach to.

  - **What a daemon is.** A supervised session marked as the workspace's daemon.
    - Its control socket answers `connect` with the loopback WebSocket address, and only to a caller that names the daemon's current start.
    - The token never touches disk or argv. The daemon removes it from its own environment, so its tools do not inherit it.
  - **Starting.** `daemon start --json` prints one line, `{"id","url"}`, for a client host to read.
    - Starts in one workspace take turns through a lock.
    - A lock left behind by a start that is gone is never removed automatically. The start refuses and names `__PRODUCT_CLI_NAME__ daemon unlock`.
    - A daemon that cannot hand over its address fails its start and is not left running.
  - **The desktop app attaches** to the workspace daemon and starts one only when none is running.
    - Closing the window leaves the daemon running.
    - If the daemon stops while the window is open, the window says so and offers Reconnect.
  - **`agent-ui-web`.** The WebSocket session client reports when its retries are exhausted (`onGiveUp`, and `onConnectionLost` in `useWsSession`).

- 6ae3f28: A served runtime can list its workspace's sessions, start a new one and switch to another without the
  process or any client connection restarting. The GUI shows them in a sessions sidebar.

  - `agent-interface-session` is **`major`** for two reasons:
    - It adds `ISessionListing`, `ISessionDirectory` and `ISessionSwitchedEvent`.
    - `IInteractiveSessionEvents` gains a required `session_switched` event. An exhaustive map over the
      event names stops compiling until it classifies the new event.
  - `agent-transport` is **`major`** for the same kind of reason:
    - It adds the wire messages `list-sessions` → `sessions`/`sessions_error`, `new-session`,
      `switch-session`, and the broadcast `session_switched`.
    - It adds a `sessionDirectory` handler option. A refusal to switch comes back as a
      `protocol_error` carrying the reason.
    - An exhaustive map over message types must add the new variants.
  - `agent-transport-ws` passes a configured `sessionDirectory` to every connection.
  - `agent-framework` is **`major` because `IRuntimeHostHandle.session` is now a `SessionSlot`**, not the
    `InteractiveSession`, and `bindTransports` receives the slot.
    - The slot is an `IInteractiveSession` that forwards to the current session. Members outside that
      interface are read through `host.session.current`, which changes on a switch.
    - Adds `InteractiveSession.whenInitialized()`.
    - Exports `listUnreadableSessions`.
  - `agent-ui-web` is **`major`**:
    - `IWsSessionState` gains session listing state and actions.
    - It adds a `SessionSidebar`.
    - `/resume` opens the sidebar.
  - `agent-cli`: `__PRODUCT_CLI_NAME__ --serve` provides the session directory, and refuses a switch that would lose
    work in progress. External-event grants belong to the run: a switch reopens them on the new session,
    as the TUI already does.
  - External-event grant history (spent tokens, rate windows, revocations) belongs to the run. The new
    option `externalEventGrantHistory` (from `createExternalEventGrantHistory()`) is shared by every
    session that a served runtime or the TUI builds. A session switch therefore replays no spent token
    and resets no rate limit. The TUI previously had this gap when it switched sessions.

- 57f57f5: A daemon keeps several sessions live, and each client is bound to its own: one client's switch moves
  only that client.

  - `agent-interface-session`: `ISessionBinder`/`ISessionBinding`, the session-change refusal codes with
    `isSessionChangeRefusal`, and listing rows that may say `live` and `clients`.
  - `agent-framework`: `SessionPool` and `SessionChangeRefusal`.
  - `agent-transport` (**major**): a new server frame, `session_change_failed`, which an exhaustive
    consumer must handle. A refused `new-session` or `switch-session` now answers with it, carrying a
    `code`, instead of `protocol_error`; both requests take an optional `requestId` that it echoes.
  - `agent-transport-ws`: the `sessionBinder` option binds each connection to its own session and
    releases the binding when the connection closes.
  - `agent-cli`: `__PRODUCT_CLI_NAME__ --serve` and the daemon keep up to four sessions live. Each WebSocket client and
    attached terminal is bound to its own session; leaving a busy session is no longer refused, and only
    the last driver of a session with a pending prompt is kept from leaving it. Grants and the supervised
    name stay on the runtime's first session, and its reported activity covers every live session.
  - `agent-ui-web`: a refused new or switch shows the host's reason as a notice (an older host's
    `protocol_error` still does); the session sidebar marks live sessions and counts the other clients
    on each; after a reconnect to a host that keeps sessions live, the GUI returns to the session it was on.
  - `agent-ui-terminal`: an attached terminal shows why a switch was refused, and the picker's switch
    stays pending until the host answers; the session picker marks live sessions and their clients.

- ba822c1: An attached client reads a workspace entry's detail, stops a waiting self-paced loop, completes
  subcommands, and sees status changes another client made.

  - `agent-interface-session` (major): `IInteractiveSession` gains the required roles
    `ISessionExecutionDetail` and `ISessionSelfPacedLoopControl` (`TWaitingLoopStopOutcome`), and the
    exhaustively mapped event map gains `status_changed`.
  - `agent-transport` (major): `IProtocolSession` gains both roles; the wire unions gain
    `read-execution-detail`, `stop-waiting-loop`, `execution_detail`, `execution_detail_error` and
    `waiting_loop_stop`; `status_changed` is pushed as `session_status`; `isObserverMessageType` is
    exported from the root and `./client`.
  - `agent-interface-command` (minor): `ICommandListEntry` gains optional `argumentHint` and
    `subcommands` (`ICommandSubcommandEntry`).
  - `agent-cli` (minor):
    - `__PRODUCT_CLI_NAME__ session attach` and an attach from `__PRODUCT_CLI_NAME__ session view` open the full terminal UI,
      the one `__PRODUCT_CLI_NAME__ --attach` opens, in drive mode or, with `--observe`, read-only. The reduced
      attached view is gone.
    - A served runtime names each of its sessions after the session's first real turn.
  - `agent-framework` (minor):
    - `InteractiveSession` gains `stopWaitingSelfPacedLoop(reason?)`: it stops the one waiting loop,
      or stops none and names `/loop stop` when several wait. `SessionSlot` forwards it and
      `readExecutionWorkspaceDetail`.
    - The session emits `status_changed` when its mode, model, effort, goal or name changes, after a
      command, a turn, a rename or a goal or plan transition.
    - A new option `autoName: true` makes the session name itself once, after its first turn, with its
      current provider; it keeps a name it already has and lets a rename made meanwhile win. Off by
      default.
    - The command catalog carries each command's `argumentHint` and `subcommands`.
  - `agent-ui-terminal` (major):
    - The full terminal UI attached to a host's session reads a workspace entry's detail, sends input
      to a background task, stops a waiting self-paced loop on Esc, and completes subcommands.
    - `renderAttachedApp` takes `mode: 'drive' | 'observe'` (default `'drive'`) and `announce`. In
      observe mode the terminal sends only what an observer may send, refuses prompts, host commands,
      abort and loop stop with a read-only notice, still runs `/exit` and its own commands, and its
      status bar says it is observing. `ITuiChannelSnapshot` gains `readOnly`.
    - The in-process terminal no longer names sessions; it builds its session with `autoName: true`.
      `ITuiInteractionChannelOptions.onAutoNamed` is removed.

- 6e6b06b: `__PRODUCT_CLI_NAME__ --attach` puts the full terminal UI on this workspace's running daemon.

  - **`agent-ui-terminal`:**
    - `renderAttachedApp` renders the same App over a wire connection, through `WireTuiChannel`, a second implementation of the TUI's channel port.
    - Leaving detaches; the daemon keeps running.
    - The session picker lists and switches the daemon's sessions. It opens on the daemon's answer to `/resume`; a daemon that cannot list its sessions says why instead.
    - With no saved sessions to resume, `/resume` says so and keeps the prompt, instead of opening an empty picker that blocks input. This applies to the in-process TUI too.
    - The session picker lists an unnamed session by the part of its id that differs, not by the `session_` prefix every id shares. This applies to the in-process TUI too.
    - The status bar names the daemon's current session: its name, or else its short id.
    - A question already open when the terminal attaches is shown, and a long session's history reaches the terminal without the daemon cutting it off.
    - Features that belong to the runtime process say they are unavailable while attached: the plugin manager, background task details and sending to an agent job.
  - **`agent-cli`:**
    - `__PRODUCT_CLI_NAME__ --attach` finds the workspace daemon and asks the user to confirm on the terminal, as `__PRODUCT_CLI_NAME__ session attach` does, then attaches.
    - Options that shape a session are refused, because the daemon shapes its session.
    - A terminal attached over the supervised socket can now list, start and switch sessions.
    - A client's command no longer stops or restarts the workspace daemon. `/language`, `/reset`, `/exit` and provider setup or switch keep their saved change, and the client is told to run `__PRODUCT_CLI_NAME__ daemon stop`, then `__PRODUCT_CLI_NAME__ daemon start`.
    - `__PRODUCT_CLI_NAME__ --attach` installs the plain TUI's process guards, so an error the plain TUI survives no longer ends the attached terminal.
    - A client's command no longer stops or restarts any supervised session either; the client is told to run `__PRODUCT_CLI_NAME__ session stop <id>`, and the saved change applies to a new session from `__PRODUCT_CLI_NAME__ session start --background`.

### Patch Changes

- d61e159: The session protocol gains a read-only `observe` role.

  - `createSessionMessageHandler({ role: 'observe' })` follows the session's conversation, streaming,
    tool, background, usage and workspace events and answers reads of this session. The default role
    stays `drive`, which is unchanged.
  - An observer never subscribes to `permission_request` or `ask_request`. A session with only observers
    attached therefore still denies a permission and cancels a question at once instead of waiting for a
    surface that may not answer. Observers still see `prompt_resolved`.
  - An observer cannot submit, run commands, abort, cancel the queue, control background tasks, answer
    prompts, or read personal or other sessions' usage reports. Each such message is answered with a
    `protocol_error` and changes nothing. Only an explicit list of reads is accepted, so a message type
    added later is refused to observers until it is classified.
  - `ATTACHED_SURFACE_MAX_PENDING_BYTES` (1 MiB) is the backpressure budget a carrier passes to
    `createOutboundDelivery` for a terminal attached on the same host. A reader that falls that far
    behind is cut off and reported to the carrier, and other surfaces keep streaming. No carrier uses it
    yet.
  - `agent-cli`: a supervised session's control endpoint no longer includes its generation in a
    refusal to a caller that did not present it.

- 8625a14: Supervised session control is bound to one process start.

  - Each supervised session start writes a fresh random generation into its private registration. Its
    control endpoint echoes that generation in every reply and refuses any request that carries a
    different one, or none.
  - `session view` keeps the generation each row was verified with. Stop and linked-PR opening send it,
    so a session that restarted under the same id since the row was shown is refused instead of acted
    on. A stop confirmation also refuses when the row's generation changed while it was open.
  - `session stop`, `rename`, `link-pr` and `unlink-pr` read the generation at request time and the
    session itself checks it, closing the window between the liveness check and the action.
  - A registration without a generation (written by an earlier version) is listed but never
    controllable; restart that session to control it again.
  - The generation is never printed by `session list` in text or JSON.

- 997f2fb: A revoked or closed external-event grant checks the token before it answers, so only a caller holding a valid
  token for that grant learns it was revoked; anyone else gets exactly the refusal a live grant gives. The TUI keeps
  revoked grants open-and-revoked on each session it binds so their tokens are still checked. The per-grant counters
  now also count the refusals the HTTP endpoint decides itself (a missing token, an oversize body).
- e689c8e: Follow-ups to connection approval and `/handoff`.

  - `agent-transport-webrtc-web` — the browser remote client says `Waiting for the host to approve this connection…`
    (`awaiting-approval`) after pairing, and `Connected` only once the host's session answers. A host that closes the
    channel instead is shown as `refused` and is not retried, since a retry would only ask the operator again; a
    first connection lost before the host answered is `failed`. Reconnect attempts count until the host admits a
    connection, so a link that keeps dropping while approval is pending gives up instead of asking again and again.
  - `agent-core`, `agent-session`, `agent-framework` — a turn that did not come from the operator stores its
    `turnSource` (`peer`, `external`, `agent-wakeup`) beside `driverId` on the user message and in the display
    history (`IRunOptions.turnSource`), so a session handed off keeps where each turn came from.
  - `agent-cli` — a `/handoff` resent after a lost confirmation reports what stays behind as it is now, not as it was
    at the first attempt, and after refusing to resend a session that changed, the hand-off status shows that refusal
    instead of the earlier lost confirmation.

- 6e4c6ee: Device mesh discovery holds up better against endpoints and peers that misbehave.

  - A direct path's admission deadline starts only from a `hello`, `offer` or `answer`, so ICE candidates
    that trail an admitted connection no longer set a working path aside.
  - An endpoint or signaling carrier that keeps failing is set aside for longer each time it fails
    again, until a connection over it is admitted.
  - An mDNS lookup keeps listening briefly after the first matching answer, so a faster answer from
    another host cannot hide the peer's own.
  - The device lists read from public records are bounded per paired device, each device's newest
    before any device's next, and the chunks of one list carry a shared version, so a read that finds
    chunks of two versions yields no list. Records written before this change are not read as lists.
  - CLI processes that share `$PRODUCT_USER_STATE_DIR/devices/address-cache.json` apply each change to the file as it
    is on disk, so one process no longer overwrites what another learned.

- 4241fc5: Device mesh follow-ups.

  - A device with no identity is pointed to `/devices add` on one of the user's devices and `/devices join`
    here, as well as to `/devices init`. The message says that `init` is for the first device only,
    because it creates a separate identity that can never link to the user's other devices. The `/devices`
    description and the `init` subcommand say the same.
  - An identity created mid-session (`/devices init`, or a successful `/devices join`) opens the mesh
    without a restart when `transports.mesh.enabled` is on.
  - If a session stalls for longer than the mesh lock's stale window (for example while the machine
    sleeps), another session can take the mesh over. The stalled session now notices this on its next
    lock refresh, closes its own mesh, and says why. Two sessions no longer run it together.
    `holdExclusiveFileLock` has a new `onLost` option for this.
  - `/peers` and `/handoff` still list and reach linked mesh devices when local same-host peer discovery
    fails. `/peers` says why sessions on this host are not listed. `ICommandLocalPeersAdapter` has a new
    optional `localDiscoveryOff` field for this.
  - `agent-transport-webrtc`: when lists become newer on a node (reissued, revoked, or adopted from a
    peer), the node sends them over every admitted connection instead of waiting for the next handshake.
    Reissues, revocations and enrolments in the CLI take effect this way at once. A receiver adopts a
    pushed list only if it is newer, issued by this user's signing key, and verifies. The push does not
    depend on the peer's capabilities, and it never reaches the application's message handlers.

- 05d5391: The embedded TURN relay says why it cannot listen — the port is taken, the host is not an address of
  this machine, or the port needs privileges — and keeps the bind error as `cause`; the CLI names the
  relay setting that cause asks you to change. Mesh options are no longer checked while
  `transports.mesh.enabled` is off, so a mistake in them does not report that the mesh could not start.
- bbe9689: On a host that cannot prove a project write stays inside the project (every platform but Linux), a
  trusted workspace no longer composes project memory, whose every save would be refused there. Memory
  is shared through the repository, so it is not moved to a per-user store: turning it on prints once
  that it stays off and why, and the run continues instead of failing on the first capture. Linux is
  unchanged.
- 9721162: A trusted workspace saves its sessions on macOS and other hosts without Linux's project-write guarantee.

  - **`agent-framework`:** `supportsWorkspaceProjectMutation(platform?)` tells a host in advance whether project writes can be proven to stay under the trusted root. The project writer uses the same answer, so the two cannot disagree.
  - **`agent-cli`:**
    - Where project writes cannot be proven safe, a trusted workspace keeps its sessions in the user session store (`$PRODUCT_USER_STATE_DIR/sessions`). They are listed for that workspace by their working directory, so `/resume`, the sessions sidebar, `--continue` and `__PRODUCT_CLI_NAME__ session list` find them. Nothing is written under the project root.
    - Before this, every save in a trusted git workspace on macOS was refused, and those surfaces listed nothing.
    - Linux keeps trusted sessions in the project, as before.
    - `__PRODUCT_CLI_NAME__ session list`, `__PRODUCT_CLI_NAME__ usage` and `__PRODUCT_CLI_NAME__ session analyze` report such sessions as user sessions, never as project sessions.

- 57280bf: Every published package now declares `"engines": { "node": ">=22.12.0" }`. Before, 27 of the 38
  packages declared no floor (`agent-core`, `agent-tools` and every provider among them),
  `agent-session` and `agent-file-authority` declared `>=20.19.0`, and the other nine declared
  `>=22.0.0`, so a consumer on Node 20 saw at most a warning from a transitive dependency.

  Why 22.12: `agent-cli` and `agent-ui-terminal` need Node 22 through `ink` 7, and the CommonJS entries
  of `agent-tools` and its dependents, `agent-transport`/`node` and its dependents, and
  `agent-ui-terminal` `require()` ESM-only dependencies (`p-limit`, `jose`, `chalk`), which Node 22
  supports unflagged only from 22.12. `engines` is advisory unless the consumer enables `engine-strict`.

  No code changes: `tsdown` now reads `node22.12.0` as its build target from the field.

- 1efb124: `@robota-sdk/agent-cli` and `@robota-sdk/agent-ui-terminal` are now ESM-only. Their CommonJS entry
  could never load: it pulls in Ink, whose `yoga-layout` dependency starts with a top-level `await`, so
  `require()` failed on every Node version with `ERR_REQUIRE_ASYNC_MODULE`. The packages no longer
  declare a `require` condition or ship `index.cjs`/`index.d.cts`, so `require()` now fails at resolution
  with `ERR_PACKAGE_PATH_NOT_EXPORTED`. Load them with `import` or `import()`, which is unchanged. The
  `__PRODUCT_CLI_NAME__` executable is unaffected.
- 18c0d5c: Every published package now exports `./package.json`, so `require('<package>/package.json')` and
  `import('<package>/package.json', { with: { type: 'json' } })` work instead of failing with
  `ERR_PACKAGE_PATH_NOT_EXPORTED`, and each tarball now ships the package's `CHANGELOG.md`.
- caaab20: `/rewind` works again. Every session the CLI builds for a trusted workspace captures edit
  checkpoints; before, none did, and `/rewind` failed everywhere with "Edit checkpoints require
  project authority."

  - `agent-cli` (patch): a trusted workspace composes an edit checkpoint store for the terminal UI, a
    print run, a served runtime and each session a daemon keeps live. Every session gets its own
    store, pooled or switched to in the terminal UI, since two can run turns at the same time. On a host that cannot prove a project write
    stays inside the project (every platform but Linux), none is composed: a checkpoint could be
    neither saved nor restored there.
  - `agent-command` (patch): where a session has no checkpoints, `/rewind` says why: a restricted
    workspace is told to run `__PRODUCT_CLI_NAME__ trust --yes` and restart __PRODUCT_DISPLAY_NAME__, and a host that cannot write
    the project safely says so. `/rewind list` reports this as a failed command instead of throwing.
  - `agent-framework` (minor): a checkpoint operation on a session without a store throws
    `EditCheckpointsUnavailableError`, whose `reason` is `host-cannot-write-project`,
    `restricted-workspace` or `no-checkpoint-store`. It is a `WorkspaceAuthorityRequiredError`, as
    before, named `EditCheckpointsUnavailableError`. `HeadlessInteractionChannel` takes an
    `editCheckpointStore` option.
  - `agent-ui-terminal` (minor): `renderApp` takes `createEditCheckpointStore` in place of
    `editCheckpointStore`, and builds each session its own store, since a session switch can build the
    next session before the old one's turn ends. `TuiInteractionChannel` keeps `editCheckpointStore`:
    a channel runs one session.

- 227ff3a: The GUI session surface (desktop app, `__PRODUCT_CLI_NAME__ --serve --open`) is redesigned as a calm desktop app: readable
  type in a bundled Pretendard, monospace only for code and paths, surfaces separated by tone instead of
  outlines, and light and dark themes that follow the system. Agent replies read as prose, your messages sit
  in bubbles, tool calls are single quiet lines, and the composer carries the model, mode and effort. The
  permission prompt now shows what the tool was asked to run, and the title bar names the current session.
- f01868f: `sandbox.autoAllowBashIfSandboxed` takes effect. The CLI confined shell commands in the OS sandbox,
  but no session learned about the sandbox, so a confined command still asked for approval in the
  terminal UI, a served runtime and MCP serve, and a print run with no one to approve it refused it.

  - `agent-cli` (patch): a served session, and each session a daemon keeps live, receives the sandbox
    the shell tools run under.
  - `agent-framework` (minor): `HeadlessInteractionChannel` takes a `sandboxClient` option and hands it
    to the session.
  - `agent-ui-terminal` (minor): `renderApp` and `TuiInteractionChannel` take a `sandboxClient` option
    and hand it to each session they build.

- e8779c9: A subagent consults the sandbox its shell tools run under, as its parent does. With
  `autoAllowBashIfSandboxed` on, a confined command the subagent's gate leaves to the mode now runs
  without a prompt. Before, a `context: fork` skill asked for approval, and a print run refused it.
  An Agent-tool subagent in `auto` mode sent a command allowed by a broad rule like `Bash(npm *)` to
  its classifier instead. A background policy's ceiling is still checked first: nothing outside it
  runs.

  - `agent-framework` (minor): `createSubagentSession` takes a `commandSandbox` option. The fork and the
    in-process runner derive it from the parent's sandbox, the instance their inherited tools run
    under. `sandboxApprovalFor` is exported.
  - `agent-subagent-runner` (minor): `ISubagentWorkerComposition` takes an optional `createSandbox`. The
    worker builds that sandbox once and hands the same instance to `createTools` and to the session.
  - `agent-cli` (patch): __PRODUCT_DISPLAY_NAME__'s worker composition builds the OS sandbox through `createSandbox`, so
    a child-process subagent approves what its parent approves.

- f8a8a4d: The GUI surface's design now applies inside a `agent-ui` scope that each of its root components opens,
  so an app with design tokens of its own can embed the surface without either overriding the other. Such
  an app imports `@robota-sdk/agent-ui-web/styles/surface.css` into its Tailwind entry; a page that is only
  the surface keeps importing `styles/theme.css` and puts `agent-ui` on its `<html>`. `ProductMark` and
  `ProductWordmark` are exported. The browser remote client (`RemoteClient`) follows the same design, with
  its pairing states centred on the page.
- 122e82b: A child-process subagent confines and approves commands with its parent's sandbox settings as they
  stand when it starts. Before, it read its root's settings files, so a `/sandbox` change made in the
  session did not reach it. `/sandbox` changes the live sandbox and only the user settings file, which
  project settings outrank. A worktree child also missed the parent's untracked local settings.

  - `agent-subagent-runner` (minor): the runner factory takes `parentSandboxSettings`, read at each
    spawn. The start payload carries it, the IPC guard checks it is a record, and the worker hands it to
    `createSandbox` as `parentSettings`.
  - `agent-cli` (patch): __PRODUCT_DISPLAY_NAME__ sends its live sandbox's settings, and a child builds its sandbox from
    them. It refuses settings it cannot read rather than falling back to the files.

- 0368058: A running child-process subagent follows a `/sandbox` change made in its parent session. Before, it
  kept the settings it started with until it ended, so a long-running `auto`-mode subagent went on
  auto-approving confined commands after the user turned auto-allow off.

  - `agent-tools` (minor): `OsSandboxClient.watchSettings(watcher)` reports each `configure`, until
    its returned function is called.
  - `agent-subagent-runner` (minor): the runner factory takes `watchParentSandboxSettings`, and
    forwards each change to every running child as a `sandbox_settings` message. It watches before
    reading the start payload, so no change is lost while a child starts, and stops when the child
    exits or fails to start. A composed sandbox may define `applyParentSettings`. The worker applies
    each change through it. On settings it cannot take, it aborts the run, lets a running command
    finish, and ends the run with that error.
  - `agent-cli` (patch): __PRODUCT_DISPLAY_NAME__ watches its live sandbox, and a child applies each change to the
    instance its tools and approval read.

- 5a0ee96: Workspace trust no longer drops on its own. A grant was keyed by the repository config file and the
  volume's device number, so `git push -u`, a branch rename or delete, `git remote add`, or macOS
  renumbering a volume left a trusted workspace untrusted. Where the filesystem records a birth time
  (APFS, ext4, NTFS, …), the key is now the git directory's own inode and birth time, which hold through
  all of these while a repository recreated at the same path still does not inherit the grant; elsewhere
  the stricter config-based key stays. Granting or revoking also retires a trusted record left for the
  same worktree under an earlier key, so it no longer counts as a second trusted repository; it is
  marked revoked rather than deleted, so a repository that returns to that path never regains a
  generation an approval (such as a project MCP server's) was recorded against.

  Grants made before this change are keyed the old way: run `__PRODUCT_CLI_NAME__ trust --yes` once more in each
  workspace. A workspace revoked before shows as untrusted until it is trusted or revoked again.

## 3.0.0-beta.82

### Minor Changes

- e15e22b: Two of one user's devices can connect to each other over WebRTC, admitted by the device handshake.

  - `agent-transport-webrtc` — `DeviceMeshNode` keeps one connection per device pair, in either role: the
    device with the lower id offers and the other answers, so concurrent attempts resolve by rule. Both
    roles bind the handshake to the certificate the DTLS layer verified and take one remote description
    with exactly one fingerprint; before admission only handshake frames cross, and a connection counts
    as admitted only once both sides admitted each other. Each connection gets its own DTLS certificate
    (`createDtlsKeys`). A new attempt never displaces an admitted connection until it is admitted
    itself, and attempts per pair are paced. Lists adopted in a handshake, or handed over through
    `refresh`, apply at once, and a device they revoke loses its connection. Signaling runs through
    `IMeshRelay`: `WsMeshRelayClient` for the self-hosted relay's `presence` / `message` frames
    (topics capped per source and relay-wide), `createInMemoryMeshRelayHub` for tests.
  - `agent-remote-pairing` — the pair's two relay inbox topics, one per direction, come from their
    pairwise secret (`derivePairRendezvous(...).relayInbox()`).
  - `agent-cli` — a device holding the signing key reissues its roster and revocation list before they
    expire while an interactive session runs. The host can open this device's mesh endpoint from the
    identity under `$PRODUCT_USER_STATE_DIR/devices`, saving newer lists a peer hands over; no command starts it yet.
  - `agent-command` — `/devices add|join` still reports that enrolment is not available yet.

- e15e22b: The Node WebRTC transport runs on `node-datachannel` (libdatachannel, DTLS by OpenSSL). The DTLS stack
  verifies handshake signatures, so a channel binding names the party that holds the certificate's key.
  It is an optional dependency with a prebuilt binary per platform; where it cannot load, the WebRTC
  transport reports itself unavailable instead of falling back to another implementation.

  - `agent-transport-webrtc` — `RtcPeer` / `RtcChannel` wrap one connection; `loadDataChannel` replaces
    `loadWerift` (and the `loadWerift` option becomes `loadDataChannel`). Every connection has its own DTLS
    certificate, no ICE server is contacted unless configured, and `werift` is no longer a peer dependency.
    A pairing peer that finishes the handshake first and speaks at once no longer has that frame dropped: it
    is held until this side accepts, and discarded if it does not.
  - `agent-cli` — depends on `node-datachannel` (optional) instead of `werift`.

- c7f9203: Connected sessions can send each other files.

  - `/peers send-file <session-id> <path>` sends a copy of any file the operator can read to another
    live session on this host.
  - The model sends a file only through the `peer_send_file` tool. Every call asks the user, showing
    the path, size, hash and destination; no permission mode, rule or remembered consent answers it.
    The tool reaches only files inside the workspace whose path does not look like it holds secrets
    (`.env*`, `~/.ssh`, keys and credentials), and it does not exist in a turn a peer's message started.
  - The receiving operator approves every file. A received file is kept as an inert copy (mode 0600)
    under `$PRODUCT_USER_STATE_DIR/peer-files/<sender>/`. It is never run and never placed in the model's context.
    The conversation is told only its name, size and sha256. A name that leaves that directory is
    refused, a symbolic link is never written through, and nothing is overwritten.
  - Transfers travel on a channel of their own (a separate connection on this host, a separate data
    channel between devices), in chunks the receiver paces, up to 32 MiB, and are kept only when the
    whole content matches the offered sha256. A transfer that ends early is discarded; there is no
    resume.

  **API**

  - `agent-interface-session-mobility`: the `file` capability, which asks the operator for every
    request; `ConnectionAuthority.authorizeFile`; `IFileOffer` and `IFileFrameChannel`.
  - `agent-transport/node`: `sendFileOverChannel` and `receiveFileOverChannel`, the carrier over any
    `IFileFrameChannel`; `DEFAULT_MAX_FILE_BYTES`.
  - `agent-transport-webrtc`: `IDeviceMeshLink.openFileChannel` and `onFileChannel`.
  - `agent-remote-pairing`: `file` joins `DEVICE_CAPABILITIES`. A device certificate that names it is
    refused as malformed by an earlier version.
  - `agent-core`: `IToolPermissionProfile.notInPeerTurn` withholds a tool from a turn a peer's message
    started.
  - `agent-framework`: `ICommandLocalPeersAdapter.prepareFile`.

- 004fe7f: `/handoff` moves a session over a real connection.

  - `/handoff <session-id>` pushes this conversation to another __PRODUCT_DISPLAY_NAME__ session on this machine. The
    same carrier also runs between two of the user's devices over their mesh connection; no command
    opens that connection yet.
  - A hand-off is push-only: only the operator of the session that holds it starts one. A session or
    device that asks another for its session is refused.
  - The source signs a grant for that one transfer over that one channel with its device key, so a
    hand-off needs the device identity from `/devices init`. The receiving side checks it against the
    sender's certificate, then asks its own operator; without a yes nothing is sent.
  - The session travels on the file-transfer carrier, is kept aside until it matches the manifest, and
    is saved without being started. The operator there resumes it with `__PRODUCT_CLI_NAME__ --resume <id>`.
  - The source gives the session up, and ends, only once the receiving side confirms it saved it.
    Every other outcome leaves the session where it was; if the confirmation is lost, `/handoff` to the
    same session again resends the same transfer, which the receiver settles without saving it twice.
    Peer attribution (`driverId`, `turnSource`)
    travels with it.
  - `/handoff` stays user-only. Its description tells the model to suggest the command to the user.
  - `agent-transport-webrtc`: an admitted mesh link exposes the DTLS fingerprints it is bound to, and
    `judgeHandoffGrant` is exported.
  - `agent-interface-session-mobility`: a hand-off carrier may move the sealed payload whole
    (`sendPayload`), the destination verifies it with `receivePayload`, and the source can report its
    open transfer (`status`) and abandon it for any refusal the destination names.

- 189c21e: The device mesh can find and signal a peer device beyond the local network, through public
  infrastructure that sees only signed ciphertext.

  - **Rendezvous records (BEP 44):** each device publishes, per peer, its connection hints and the newest
    device revocation lists it holds as mutable items on the BitTorrent Mainline DHT (`bittorrent-dht`,
    directly over UDP), or through pkarr relays (`createPkarrRelayStore`, for clients that cannot reach
    the DHT). Every record is signed by a one-time key of the pair, direction, epoch and purpose, stored
    under a rotating salt, AEAD-sealed and padded to a fixed size; publish times are jittered per pair.
    Lookups read the peer's records at the current and adjacent epochs and reject anything that does not
    verify or open for the pair. Lists too large for one record are split into fixed-size chunks.
    `MeshDht` is the candidate source and publisher, and its `latestLists` feeds the freshness lookup
    before a remote admission with every list candidate found, newest first.
  - **Nostr signaling:** `NostrMeshRelay` carries live SDP/ICE as ephemeral events on several relays,
    under per-epoch, per-direction keys and kinds, with our own AEAD over the payload and no tags.
  - **Order:** `DiscoveringMeshRelay` tries the address cache, mDNS, then DHT records for candidates,
    and when none answers the signaling carriers in order — Nostr, then the self-hosted relay. A
    carrier that carries no admission in time is set aside for the next one.
  - **Defaults:** `DEFAULT_NOSTR_RELAYS` and `DEFAULT_PKARR_RELAYS` list well-known relays of several
    operators; `transports.mesh.options` (`dht`, `pkarrRelays`, `nostrRelays`) replaces them, parsed by
    the CLI's `parseMeshInternetSettings`, and `openDeviceMesh` takes them as `internet`. No command
    starts the mesh yet.
  - `agent-remote-pairing`: `signingSeed`, `sealRecord` and `openRecord` take a record purpose
    (`hints`, the default and unchanged; `revocation`; `signal`), and two tag purposes are added. The
    device handshake's `fetchLatestLists` may return several candidates per list kind; each is verified
    and the newest that verifies counts, so a forged "newer" list cannot hide a real one.
  - `agent-cli` declares the mesh's runtime dependencies (`bittorrent-dht`, `nostr-tools`,
    `multicast-dns`), which its bundle leaves external.

  **Breaking (pre-release, hence minor):** `IDiscoveringMeshRelayOptions.advertiser` becomes
  `advertisers` (a list).

- 5e924ee: Two of one user's devices can find each other on the local network before the relay.

  - `agent-remote-pairing` — `derivePairRendezvous` derives every place a device pair meets from their
    pairwise secret, separated by direction: rotating tags (hourly epochs, looked up one epoch either
    way), the seed of each epoch's one-time signing key, sealed connection-hint records, and the relay
    inbox topics. It takes the lists in force and refuses a device they do not name with the same
    key-agreement key, or revoke, so a rotated or revoked key stops deriving.
  - `agent-transport-webrtc` — `startLanMeshRelay` / `DiscoveringMeshRelay` look for a peer in the
    address cache, then with mDNS (`MeshMdns`, over `multicast-dns`), then on the self-hosted relay, and
    carry signals to the peer's direct endpoint (`startMeshLanListener`) on rotating pairwise topics,
    sent only as hashes. An endpoint must prove it holds the pair's topic before it carries signals,
    and is set aside when no admission follows. The mDNS announcement names no product, device or
    host, pads its instance count with names that hold for the epoch, and answers queries at a bounded
    rate. Discovery yields candidates only: admission is still the device handshake, and an address is
    remembered only after an admission it carried.
  - `agent-cli` — the device mesh endpoint can look on the local network (`lan` option), remembering
    the addresses that worked in an owner-only `$PRODUCT_USER_STATE_DIR/devices/address-cache.json`; no command starts
    it yet.

## 3.0.0-beta.81

### Minor Changes

- 3038eb7: A message from another session is instant messaging: text from an untrusted third party that
  carries no authority. What the model does with it is decided by the session's ordinary permissions —
  rules, permission mode and remembered consent — exactly like the session's own work. The per-origin
  peer policy is gone.

  **BREAKING**

  - `agent-core`: `IPermissionEvaluationContext.peerTurn` is now a boolean. It decides only whether a
    `repliesToPeer` tool exists; every other call in a peer turn is decided as in any turn. Removed:
    `isToolAvailableInPeerTurn`, `isSecretPath`, `IPeerTurnAuthority`, `TPeerReach` (now exported by
    `agent-interface-session-mobility`) and `IToolPermissionProfile.workspacePaths`.
  - `agent-tools`: `Read` and `Glob` no longer declare `workspacePaths`.
  - `agent-session`: `ISessionRunOptions.peerReach` is replaced by `peerTurn?: boolean`, and
    `ISessionOptions.allowPeerChanges` is removed. An ask in a peer turn is answered like any other:
    a consent the operator remembered answers it, and an "always allow" given there is remembered.
  - `agent-interface-session`: `IPeerTurnContext` no longer has `reach`; it carries only the reply
    route.
  - `agent-interface-session-mobility`: `peerReachOf` is removed; `TPeerReach` moves here. A delegated
    turn carries no reach.
  - `agent-framework`: the `peers.allowChanges` setting is removed (an existing value is ignored). A
    peer turn is offered the ordinary tools, plus `peer_reply`.

  **Changes**

  - `agent-framework`: the per-turn statement tells the model the message is an opinion from an
    untrusted third party, not its owner's instruction, and that it decides for itself whether and how
    to act. A message still expands no `@path` and attaches no context reference, and its requests
    still carry no provider-hosted tool, since no permission step can decide one. The session takes
    at most 6 messages a minute and 30 an hour from each sender for a turn; a message over the limit
    is refused with a reason the sender receives. A prompt answer given in the name of a `peer:` or `external:`
    driver is ignored. External-event turns keep their tool-less baseline.
  - `agent-cli`: incoming peer turns carry only their reply route.

- ec5e477: Add a credential store port (`ICredentialStore` in `agent-core`) and keep the CLI's secrets behind it: the OS keychain through the optional `@napi-rs/keyring` binding (macOS Keychain, Windows Credential Manager, Linux Secret Service), else an owner-only file under `$PRODUCT_USER_STATE_DIR/credentials`. The backend is chosen at first use, recorded, and named by `/remote-control status`; a recorded keychain that stops working fails closed instead of degrading to the file.

  The remote-control host identity key moves into the store. The old `$PRODUCT_USER_STATE_DIR/remote-host-identity.json` may have been copied by backups or dotfile sync, so it is not carried over: on the first run after upgrading a new host key is generated, the old file is removed, and the operator is told once that trusted devices must pair again.

- 44fc732: Add `/devices` for this device's identity among the user's devices: `list`, `init` (creates the identity: a recovery phrase, the master-certified signing key, this device's keys and certificate, the first roster and revocation list), `revoke <device-id>` (signing key only, no phrase; confirmed at the terminal) and `recover` (rotates the signing key from the phrase and revokes the old ones). Enrolling another device (`add` / `join`) comes with the device connection.

  The recovery phrase never enters the session: it is shown once and read with no echo on the controlling terminal (opened apart from the session's input), on the alternate screen that is cleared afterwards, and never reaches prompt history, conversation history, transcripts, traces or the model. Without an interactive terminal the phrase commands refuse. `/devices` is operator-only: never model-invocable and refused from remote surfaces. Private keys live in the host credential store; certificates, roster, revocation lists and sequence marks are kept in owner-only files under `$PRODUCT_USER_STATE_DIR/devices`.

  `agent-remote-pairing` adds `isRecoveryPhraseWord`, so a phrase can be checked one word at a time.

- 007fd90: Authority per connection: pairing stays with the local operator, and driving needs the operator's yes.

  - `agent-interface-session-mobility` — `ConnectionAuthority` decides what one connection may do.
    `presence` and `message` are allowed; `delegate` and `handoff` ask the receiving operator for every
    request; `observe` and `drive` ask once per connection. With no `IOperatorApprover` the answer is
    no. `authorizeDelegation` turns an approved task into a peer turn from where admission placed the
    peer, ignoring anything else on the request, so the receiver's policy decides what it may do.
  - `agent-transport-webrtc` — `connectionApproval` asks the operator before a connection reaches the
    session, after every proof has run. Frames the peer sends meanwhile are held (bounded) and delivered
    only after a yes. A channel that closes first withdraws the question (the approval context carries
    an `AbortSignal`), and a later answer admits nothing. A first-pairing device is pinned for
    reconnect only once it is admitted.
  - `agent-command` — `/remote-control enable` and `revoke` from a connected surface are refused, and
    `status` never shows a connected surface the pairing link.
  - `agent-framework` — the `remote-control-enable` host action runs only for the operator's own
    command, whichever command asked for it.
  - `agent-cli` — every remote-control connection, a returning trusted device included, is put to the
    operator on the host terminal; without an interactive terminal it is refused.

- 18b52cc: Built-in commands are offered to the model deliberately, each described for the model, and never
  with a trust, credential or permission-widening action.

  - `agent-interface-command` — `ICommand` gains `modelDescription?` (what the model is told, beside the
    short `/help` line), and `modelInvocable` on a subcommand entry now narrows what the model may run.
  - `agent-framework` — `ISystemCommand` gains `modelDescription?` and `modelRequiresPermission?`.
    Once any subcommand of a model-invocable command declares `modelInvocable`, the model may run only
    the bare command and the subcommands declared `true`; everything else, including an alias or an
    undeclared subcommand, is refused before the command runs. The model-facing descriptor lists only
    that subset. A model-requested monitor's command is now decided by the shell tool's gate (its
    Bash/Shell rules, the mode and the prompt) and a refusal rejects with the new
    `MonitorCommandRefusedError`. The `scriptedSession` test harness accepts `permissions` patterns.
  - `agent-session` — `Session.checkToolPermission(toolName, toolArgs)` decides an action that has a
    tool's effect by another route: that tool's PreToolUse hooks, then the gate's rules, mode,
    remembered consent and prompt — never the command sandbox's auto-approval, since the action does
    not run inside the sandbox.
  - `agent-framework` also: `ICommandMCPActivationAdapter.userActionSurface?` tells `/mcp` whether the
    user can type a session command, so the model's status names the terminal sign-in otherwise.
  - `agent-command` — `/context` (bare and `list`), `/cost` (the report, not `budget`) and `/mcp`
    (`status` only, without a prompt) are now model-invocable; `/memory approve` and `/memory reject`
    are now user-only; the model's `/monitor` is decided by the shell gate rather than by consent to
    the command's name. Every model-invocable command carries a model-facing description. The model's
    `/mcp status` shows only safe names, states and the command to suggest, and a caller that does not
    identify itself gets that view. `/context list` accounts only for turns still in context. New
    `mcpUserActionNotice`, `mcpUserActionCommand` and `mcpUnavailableServersNotice` build the fixed
    notices.
  - `agent-command-workflows` — `/workflows` carries a model-facing description.
  - `agent-mcp` — `createDiscoveredTool` accepts `authFailureNotice`: a call the server refuses for
    authentication returns that host text instead of the generic failure.
  - `agent-cli` — an MCP server that did not start because the user must approve it, trust the
    workspace or sign in is named to the model at the start of an interactive session with the
    command to suggest, and a
    signed-in OAuth server that refuses a call tells the model to suggest `/mcp login <server>` — or, in print and serve runs, the terminal
    `__PRODUCT_CLI_NAME__ mcp login <server>`.

  A command whose bare form is a complete action declares `runsBare`, so choosing `/cost` or `/mcp`
  from the autocomplete menu still runs it even though they now declare subcommands.

- 9843fe6: Sign in to a remote MCP server from inside a session, and use its tools without restarting.

  - **`/mcp login <server> [--no-browser]`** runs the same per-server OAuth sign-in as
    `__PRODUCT_CLI_NAME__ mcp login` (discovery checks, PKCE, `state`, RFC 9207 `iss`, RFC 8707 resource, the
    loopback listener, the lock-guarded store). It opens the browser through the argv opener; with
    `--no-browser`, or when no browser can be opened, it shows the authorization URL and asks for the
    redirect URL in the session's own prompt (masked), held to the same rules as a pasted redirect in
    the terminal. A failed, refused, timed-out or cancelled sign-in changes nothing and is reported by
    a fixed reason only. `/mcp login <server> --client-secret` is refused: a secret is never typed into
    a session, and `__PRODUCT_CLI_NAME__ mcp login <server> --client-secret` is named instead (also after a failed
    token exchange for a pre-registered client). `/mcp` stays user-only (`modelInvocable: false`).
  - **Connected in the same session:** after a sign-in, a server that could not connect for want of
    one goes through the normal admission (approval, fingerprint, trust) and connects, and its tools
    are offered from the next message; a server that was already connected is admitted again and
    reconnects, and its authenticator drops what it held and reads the new credential. A tool left out
    because the session already has its name is reported, and only tools actually added get
    provenance. In browser mode the authorization URL is shown in the session prompt before the
    browser opens, where the user can also choose to paste the redirect instead or cancel.
  - **`runMCPOAuthLogin`** takes `readRedirectWhenBrowserFails`: when `openBrowser` rejects, the
    loopback listener stops and the pasted redirect is read instead, for the same redirect URI. The
    loopback listener's time limit now runs from its first `wait()` — once the authorization page is
    handed over — so time spent at a prompt before the browser opens does not count against it.
  - **`Session.addTools`** (and `ICommandSessionTools.addTools`) offers tools that became usable
    mid-session, through the same permission gate and — via `ISessionOptions.wrapAddedTools`, which
    `createSession` sets — the same edit-checkpoint and reversible-execution wraps as the assembled
    tools. A name the session already has is left out, never replaced. Calls are serialized, and tools
    added while a turn runs are applied when the next turn starts, so a turn's rounds all see one
    tool list and the prompt cache misses once, at that boundary.
  - **Breaking (`agent-framework`, major):** `addTools` is a new required member of the
    `ICommandSessionTools` role port (and so of `ICommandSessionRuntime`). A host that implements the
    port itself must add it; one that passes an `agent-session` `Session` already has it.
  - **`ICommandMCPActivationAdapter.oauthLogin`** (`ICommandMCPOAuthLoginRequest`,
    `ICommandMCPOAuthLoginResult`, `ICommandMCPOAuthRedirectPrompt`) is the port behind it.
  - The sign-in notice and `/mcp status` now suggest `/mcp login <server>` in a session and
    `__PRODUCT_CLI_NAME__ mcp login <server>` in a terminal; the server's name is shown only when it is safe to paste
    into any shell, otherwise `<server>`.

### Patch Changes

- 02b7452: A reply to a peer session is decided by the permission system like any call that sends something
  off this machine, and it goes only to the sender that was admitted.

  - `agent-core` — a tool declaring `repliesToPeer` is still refused outside a peer turn; inside one it
    is decided by the ordinary steps: deny, ask and allow rules, then the mode. It declares no risk
    class, so it asks by default, is refused in plan mode and proceeds under bypass. `IPeerTurnAuthority`
    no longer has `toolUsed`.
  - `agent-session` — an "always allow" answer to the reply is remembered and answers later replies,
    as for any tool; other asks in a peer turn still need a fresh approval each time.
  - `agent-framework` — `peer_reply` asks the operator by default, showing the full text and the peer
    it goes to; `permissions.allow`/`deny` rules naming `peer_reply` apply. `PeerMessageIngress`
    refuses a message whose origin names a sender other than the admitted one, or whose admission names
    no sender, and submits the turn with the admitted identity.
  - `agent-cli` — a local peer message is taken as coming from the session it names only when that
    session confirms, at its own socket, that it is sending exactly that message to this receiver.
    The reply target, the driver id and the operator's notices come from the confirmed sender. A
    session on an earlier version cannot confirm, so its messages are refused; both sessions need this
    version to message each other.

## 3.0.0-beta.80

### Major Changes

- 64ba748: **BREAKING — ARCH-042: project filesystem access is now an explicit, host-issued authority instead of an ambient consequence of `cwd`.**

  `@robota-sdk/agent-framework` adds `WorkspaceTrustService` and the opaque
  `IWorkspaceProjectAuthority`, plus bounded reader, settings-writer, state-storage, and mutation
  facets. Public session, settings, context, checkpoint, memory, contribution, query, and replay
  contracts consume those facets. A caller that does not supply `projectAccess` is deliberately
  restricted to user-owned host state and receives no project filesystem capability.

  The framework removes or renames ambient Node/project exports. Migrate `checkSettingsFile` to
  `checkNodeHostSettingsFile`, `readMergedProviderSettingsFromPaths` to
  `readMergedProviderSettingsFromSources`, `resolveProviderSettingsWriteTargetPath` to
  `resolveProviderSettingsWriteTarget`, `FileSystemMemoryStore` / `createFileSystemMemoryStore` to
  `WorkspaceMemoryStore` / `createWorkspaceMemoryStore`, and `PluginSettingsStore` to
  `NodeHostPluginSettingsStore`. Host-only git helpers now carry the `FromNodeHost` suffix.
  `projectPaths`, `resolveSettingsPathForScope`, and `getProviderSettingsPaths` are removed; project
  consumers must use the authority facets rather than recover absolute paths.

  `@robota-sdk/agent-session` renames the Node filesystem implementation `SessionStore` to
  `NodeSessionStore` and adds explicit session-log/external-payload source and sink ports. Session
  replay no longer resolves external payload files from an ambient directory.

  `@robota-sdk/agent-interface-transport` changes `ISkillExecutionPort.loadCommands(cwd, home?)` to
  the authority-bound `loadCommands()` and removes the optional absolute-path leak
  `IInteractiveSessionStore.getFilePath`. `@robota-sdk/agent-command` consequently replaces the
  `cwd` option of `createSkillsCommandModule` with required `contributionSources`; default command
  composition accepts explicit contribution sources and discovers no project skills when none are
  provided.

  `@robota-sdk/agent-cli`, `@robota-sdk/agent-transport`, and
  `@robota-sdk/agent-transport-tui` thread the trusted-or-restricted project decision through every
  session surface. Embedded callers that need project settings, state, context, skills, checkpoints,
  or mutation must mint access through `WorkspaceTrustService` and pass the returned
  `projectAccess` (and a separately approved mutation/settings facet where required). Omitting it is
  still type-compatible but is behaviorally breaking: the surface now fails closed instead of
  reading or writing the current directory.

### Minor Changes

- 9c19c50: `/fork [name] [--same-dir]` copies the live conversation into a background session.

  The session writes a copy of its own record under a fresh id — messages, system prompt, tool schemas
  and full history, and deliberately not the sandbox snapshot, goal, plan or branch — then spawns a
  background job carrying only `resumeSessionId`. The child restores that record itself, so no
  conversation crosses the child-process boundary and the worker start payload's key set is unchanged.
  The background panel gains an `attach` control that switches the terminal onto the forked session; it
  is a view switch, never a merge, and a missing record or a terminal task is refused with the task's
  own status.

  **`@robota-sdk/agent-framework` is `major` for one reason: `ICommandHostSessionAccess` gains a
  required member.** `forkSession({ name? })` is not optional, so an external implementation of that
  role port stops compiling until it adds the method. Every other change in this set is additive:

  - `agent-interface-execution` — `TExecutionControl` gains `'attach'`.
  - `agent-interface-command` — `TCommandUiIntent` gains `{ type: 'switch-session'; sessionId }`.
  - `agent-subagent-runner` — `ISubagentWorkerComposition` gains the optional `openSessionStore`, and
    the worker resumes a record when the job names one. A composition that registers no store and
    receives no `resumeSessionId` behaves exactly as before.
  - `agent-framework` also gains the fork-record builder, `SessionTurnMemory`, and
    `IAgentBackgroundTaskRequest.resumeSessionId?`; `loadSessionRecord` now returns
    `restoredSystemPrompt`, which makes a record field that was written and never read take effect on
    restore.
  - `agent-executor`, `agent-command`, `agent-transport-tui`, `agent-cli` — the spawn input, the
    `/fork` module and the attach control that carry it to the surface.

- 3ac6c48: Remote MCP servers get a client authentication port. OAuth and a dynamic header helper will plug
  into it without the transport changing.

  - **`IMCPClientAuthenticator`:**
    - A host registers one for one server identity: `authenticatorFor` on the CLI's MCP client
      composition, or `authentication` on `IMCPHttpEndpoint`.
    - The Streamable HTTP transport asks it for headers on every request to that server, after
      admission. Its headers override a static header of the same name.
  - **Failures:**
    - A 401/403 is retried at most once, with fresh authorization, when the authenticator answers
      `retry`.
    - Otherwise the connection is refused with `MCPAuthenticationError`, which is classified as
      `auth`. Neither the credential nor the authenticator's text appears in it.
    - There is never an unauthenticated attempt.
  - **`oauth` and `headersHelper` in a definition** were silently ignored.
    - On a remote server they are now decoded as `unsupportedAuthentication`: the server stays
      listed, and admission refuses it by name (`unsupported-authentication`) instead of connecting
      without the credential.
    - On a stdio server they are a definition problem.

- 9368d00: Advisor escalation: the main model can consult a second model at the decision points it chooses.

  With an advisor configured (`--advisor <profile>[:<model>]`, or the `advisorModel` setting that
  `/advisor` saves; the flag wins), the session gets an `Advisor({ question? })` tool. The advisor reads
  the whole conversation — system prompt, messages, tool calls and results — serialized into one prompt
  and sent with `toolChoice: 'none'`, truncated from the front to fit its window with the system prompt
  kept, and declines when even that does not fit. Its answer comes back framed as guidance to verify;
  an empty or refusing answer reads as declined. Calls are limited to two per turn and a fixed number
  per session, parallel calls in one round share those limits, and a repeated question in the same
  turn returns the earlier answer. A request that was sent counts even when the provider failed (the
  decline is reported by class, never by its text); only a call declined before sending gives its slot
  back.

  Advisor usage, including in-process subagents', is recorded where each turn's usage is recorded —
  the persisted session history, under the advisor's own provider and model — so `/cost`, usage reports
  and resumed sessions include it. `/cost` now totals that history and prices each part on its own
  model, showing "mixed" when more than one model was priced.

  `/advisor <model>` and `/advisor off` change only where calls go, never the tool list, so the main
  model's prompt cache is not invalidated mid-session; the tool is added only when a session starts
  with an advisor. Sending history to a destination (provider type and endpoint host) the main model
  does not already use needs a one-time consent per destination, kept in the user settings file; a
  refusal is remembered for the session. The organization's `allowedProviders` applies, and
  `PRODUCT_DISABLE_ADVISOR=1` turns it off completely. In-process subagents inherit the advisor, bound
  to their own conversation; child-process subagents do not get it.

  **`@robota-sdk/agent-framework` is `major` for one reason: `ICommandHostSessionAccess` gains a
  required member,** `getSessionUsage()`, the session's persisted usage records. An external
  implementation of that role port stops compiling until it adds the method. The rest is additive.

  - `agent-session` — `formatConversationEntries`, the one text rendering of a conversation, now used
    by compaction too. It keeps tool calls and results, marks a user message a peer session sent
    (`user [from "peer:<id>"]`), and JSON-encodes every message onto one line so no content can forge
    another entry; compaction previously flattened all of this. `Session.getProvider()` returns the
    provider the session currently uses.
  - `agent-framework` — `AdvisorController`, `createAdvisorTool`, the advisor spec helpers, provider
    destinations (`describeProviderDestination`, `rememberProviderDestination`), `getSessionUsage` and
    `ISessionUsageRecord`, the `onUsageRecorded` session option, and the optional `advisor` command
    host adapter. Session assembly binds a host-supplied Advisor tool to the session holding it.
  - `agent-command` — the `/advisor` command module; `/cost` reads the session's persisted usage.
  - `agent-cli` — the `--advisor` flag, `advisorModel` setting, per-destination consent store and kill
    switch.
  - `agent-ui-terminal` — a usage line from another source (the advisor, a background task) names that
    source and leaves out the context window it does not have.
  - `agent-session-analytics` — personal usage counts an advisor call's tokens and cost toward its
    turn without counting it as a turn.

- 0d369ce: Remote MCP servers can take their request headers from a header helper.

  - **Declaring one:** `"headersHelper": { "command": "/absolute/path", "args": [...] }` on a remote
    server definition.
    - `${}` templates are refused, as they are for stdio.
    - The shell-string form other clients accept is refused, with a message showing the argv form.
    - `headersHelper` is no longer reported as unsupported authentication; only `oauth` is.
  - **Allowing one:** a helper runs only when all of these hold:
    - its exact command and arguments are listed in `mcpHeaderHelpers` in the user's own settings.
      A project, local, managed or plugin source cannot add to that list.
    - the server's activation is approved. The helper is part of the definition fingerprint, and the
      activation endpoint shows it beside the URL, with arguments quoted and control characters
      escaped.
    - for a `project` or `local` definition, the workspace is trusted.

    Otherwise the server is refused with `headers-helper-not-allowed` or `headers-helper-untrusted`.
    It is never connected with its static headers alone.

  - **Running it** (`agent-cli`):
    - No shell. It runs in the project directory for a `project`/`local` definition, and in
      `$PRODUCT_USER_STATE_DIR` otherwise.
    - Its environment is the host's without runtime-loading variables (`NODE_OPTIONS`, `LD_*`,
      `BASH_ENV`, …). A `project`/`local` helper also gets no credential-shaped variables.
      `PRODUCT_MCP_SERVER_NAME` and `PRODUCT_MCP_SERVER_URL` are set. For a `project`/`local` helper
      the URL keeps its `${VAR}` references instead of what the environment expanded them to.
    - Limits: 10 s and 64 KiB of stdout. Stderr is discarded. The process tree is killed on timeout
      or cancel.
  - **Its output** (`agent-mcp`, `parseHeadersHelperOutput`):
    - Exactly one JSON object of string values.
    - Refused: invalid or duplicate names (case-insensitive), more than 32 headers, and headers the
      transport owns (`Host`, `Content-Length`, `Transfer-Encoding`, `Connection`, `Content-Type`,
      `Accept`, `Mcp-Session-Id`, `Mcp-Protocol-Version`, `traceparent`).
  - **When it runs:** once per connection, one run at a time, and once more after a 401/403.
    - Requests refused together cost one new run: the reusable `MCPSingleFlightCache` tags each value
      with a generation and drops it only when the refused request used the current one.
    - `IMCPAuthorizationRejection` now carries `authorization`, the object `authorize` returned for
      the refused request, so an authenticator can tell which credential was refused.
    - A reconnect runs the helper afresh. A helper still running when the CLI exits is killed.
    - Failures are `MCPHeadersHelperError` with a fixed reason. Nothing the helper printed reaches an
      error or a diagnostic.
  - `IMCPHttpEndpoint.authenticationRequired` refuses admission (`authentication-unavailable`) when no
    authenticator is registered.

- d4189b9: The rest of the per-server MCP OAuth lifecycle: signing in to a server without a local browser,
  signing out of it with token revocation, and each server's sign-in state in `/mcp`.

  - **`__PRODUCT_CLI_NAME__ mcp login <name> --no-browser`** prints the authorization URL and reads the redirect URL
    the user pastes back (not echoed). `runMCPOAuthLogin` takes `readRedirect` for this; nothing
    listens on the redirect URI then. The pasted URL is held to the loopback listener's rules through
    `createPastedRedirectAcceptor`: it must be the registered redirect URI (same origin and path, no
    user info), carry the sign-in's `state` (compared in constant time), and is accepted once; an
    error redirect is `authorization-denied` without its `error_description`, and the RFC 9207 `iss`
    check applies as before. `openBrowser` now also receives the redirect URI. `readRedirect` gets a
    signal that aborts on cancel or at `callbackTimeoutMs` (5 minutes by default, as for the loopback
    listener); a paste longer than the prompt accepts fails as `redirect-too-long`.
  - **Signing out** (`runMCPOAuthLogout`; `__PRODUCT_CLI_NAME__ mcp logout <name>`; `/mcp logout <serverId>`):
    deletes the stored credential under the refresh lock, then revokes the refresh token and the
    access token (RFC 7009) when the stored issuer advertises `revocation_endpoint`. Revocation is a
    POST through the egress policy that never follows a redirect and is byte-bounded; it authenticates
    the client by `revocation_endpoint_auth_methods_supported` when advertised, otherwise the way its
    refresh does. The local delete always happens. Each token's outcome is reported in `tokens`, and
    overall as `revoked`, `partial`, `unsupported`, `failed` or `not-attempted`, with fixed reasons
    only (new: `revocation-failed`, and `token-type-not-revocable` for RFC 7009
    `unsupported_token_type`). `/mcp logout` also makes the session's authenticator drop the token it
    holds (`IMCPOAuthAuthenticator.forget`).
  - **Sign-in state:** `readMCPOAuthCredentialState` answers `signed-in`, `expired-refreshable`,
    `sign-in-required` or `signed-out` — never anything token-derived. `/mcp` shows it for every
    OAuth server; a server this session was told needs a sign-in reads `sign-in-required`.
    `ICommandMCPActivationAdapter` gains optional `oauthStatus` and `oauthLogout`
    (`ICommandMCPOAuthStatus`, `ICommandMCPOAuthLogoutResult`).
  - **No in-session sign-in:** signing in stays `__PRODUCT_CLI_NAME__ mcp login <server>` in a terminal, since it
    needs the terminal (browser, pasted redirect, hidden secret prompt) a running session owns. `/mcp`
    names that command for a server that needs a sign-in, as does the session's sign-in notice; the
    server name is shown there only when it is safe to paste into any shell — a plain token not
    starting with `-` or `=` — and is otherwise replaced by `<server>` (`shellArgumentForDisplay` in
    `agent-core`; nothing is quoted, since quoting rules differ between shells). Server names in OAuth
    notices have control and format characters escaped.
  - **Refresh hardening:** on `invalid_grant`, the store is read again under the lock; a refresh token
    another holder rotated in meanwhile is kept (and used when still valid) instead of being deleted.
    The expiry skew is capped at half the token's lifetime, so a short-lived token is not refreshed on
    every request; credentials now record `issuedAt` for this.

- 9edae52: Remote MCP servers can authenticate with OAuth: `__PRODUCT_CLI_NAME__ mcp login <name>` signs in, and sessions
  send the stored token.

  - **Declaring it:** `"oauth": { "clientId"?, "callbackPort"?, "authServerMetadataUrl"?, "scopes"? }`
    on a remote server definition, decoded into `IMCPOAuthConfig`.
    - `authServerMetadataUrl` must be `https`. `scopes` wins over the server's metadata and a 401's
      `scope`.
    - A `clientId` needs a `callbackPort`: a pre-registered client's redirect URI is fixed.
    - `clientSecret`, unknown keys and `${}` templates are refused; `oauth` beside `headersHelper`,
      or on a stdio server, is refused.
    - `oauth` is no longer reported as unsupported authentication, and it is part of the definition
      fingerprint.
  - **Signing in** (`runMCPOAuthLogin`; `__PRODUCT_CLI_NAME__ mcp login <name> [--client-secret]`):
    - Discovery is done here, not by the SDK's `discoverOAuthServerInfo`: the protected-resource
      metadata `resource` must be the canonical server URL, the authorization server's `issuer` must
      be the server it was fetched for, the server, authorization, token and registration
      endpoints must be `https`, and the authorization server must advertise PKCE `S256`
      (`pkce-unsupported` otherwise). A 401's `resource_metadata` is never followed to another origin,
      and a server without resource metadata is not guessed at.
      `authServerMetadataUrl` skips resource discovery.
    - Dynamic client registration when there is no `clientId`; PKCE, a random `state` and the
      RFC 8707 resource indicator on the authorization request; the RFC 9207 `iss` checked on the
      redirect when sent, and required when the server promises it.
    - The loopback callback listens on `127.0.0.1`, checks `Host`, answers only `GET /callback` with
      the sign-in's `state` (compared in constant time), once, within 5 minutes, and serves a static
      page that never shows `error_description`.
    - The browser opens by argv (`open`, `xdg-open`, `rundll32 url.dll,FileProtocolHandler`) and only
      for an `https` URL. `--client-secret` asks for the secret without echo (or reads stdin's first
      line) and only for a pre-registered client.
  - **Network:** every OAuth request goes through the egress policy and is capped at 256 KiB.
    `agent-core` adds `postWithEgressPolicy`, which refuses a redirect (`redirect_refused`) instead
    of following it; registration, token and refresh requests use it.
  - **Storage:** `IMCPOAuthCredentialStore` (`get`/`set`/`delete`), keyed by the server's security
    identity and canonical URL together. `createFileOAuthCredentialStore` keeps 0600 files in a 0700
    `$PRODUCT_USER_STATE_DIR/mcp-credentials/`. The issuer, token endpoint and client (with its secret, if any, and
    the client authentication method dynamic registration returned) are stored with the tokens. A
    sign-in stores its credential under the refresh lock, so a refresh in flight cannot overwrite it.
  - **Sessions** (`createOAuthAuthenticator`, wired for every `oauth` definition):
    - Sends the stored token as `Authorization: Bearer`, refreshing it first when expired — including
      a token cached earlier in the session — and only at the stored token endpoint.
    - One refresh at a time per credential: in a process through `MCPSingleFlightCache`, across
      processes under `createFileOAuthRefreshLock`, re-reading the store once the lock is held. A
      stale lock is taken over, and a lock released, only after it is renamed aside and proven to be
      the one judged — never another process's fresh lock.
    - A 401 rediscovers, then refreshes once and retries; an authorization server that changed clears
      the tokens — compared, under the lock, with what is stored then, so a newer sign-in is kept. `invalid_grant`, or nothing stored, asks the user to run `__PRODUCT_CLI_NAME__ mcp login <name>`. A 403
      `insufficient_scope` fails and names the scope.
    - An `oauth` definition is never connected without the authenticator (`oauth-unavailable`).
  - Failures are `MCPOAuthError` with a fixed reason; no code, verifier, token, secret or
    authorization-server text reaches an error, a notice or a log.

- 4078a72: Model fallback chain. `--fallback-model a,b` (or the `fallbackModel` settings array; the flag wins) names up to three models a turn moves to when its model is overloaded, unavailable or failing on the server. An entry is a provider profile, `profile:model`, a bare model on the primary's provider, or `default`. The move happens only before any output has streamed, lasts for the current turn, and is shown as a system note; entries that cannot be built are passed over and entries outside the organization's `allowedProviders` are dropped with a notice. `FallbackProvider` in agent-framework implements it over the session's provider; `IChatOptions` gains `executionId`, `onModelFallback` and `preserveContextWindow`, `IAIProvider` gains optional `resolveModelRoute`, and the execution loop emits a `provider_fallback` event and attributes requests, call observations, committed replies, the response cache and usage to the model that answered. A turn that ran on more than one model records per-model `modelShares` on its usage observation, which personal usage reports split by model and provider. A `/provider` switch keeps the chain, read again for the new primary.
- 3131209: `__PRODUCT_CLI_NAME__ mcp serve` can serve a remote MCP client as an OAuth resource server.

  `agent-transport-mcp` gains `createMcpRemoteHttpHost`, which admits requests only by an OAuth access
  token checked by an injected `IAccessTokenVerifier`. Its endpoint path and its RFC 9728
  protected-resource metadata path are derived from the `https` public URL, so a proxy prefix works,
  and Host and Origin are checked against that public origin. A refusal has an empty body: `401` with
  `WWW-Authenticate: Bearer resource_metadata="…"` (plus `error="invalid_token"` when a token was
  presented), or `403` with `error="insufficient_scope"`. The token is verified before anything is
  counted, and only failures are counted, per client address, so a valid token is never throttled;
  `X-Forwarded-For` is believed only from a configured trusted proxy. Each refusal goes to an injected
  audit sink as a reason and an address class, never token text. The host stays stateless and issues
  no `Mcp-Session-Id`. The loopback `createMcpHttpHost` is unchanged.

  `agent-cli` adds `--http-public-url`, `--http-host`, `--oauth-issuer`, `--oauth-scopes`,
  `--oauth-allowed-subjects` and `--trusted-proxy` to `__PRODUCT_CLI_NAME__ mcp serve`. It binds an address other than
  `127.0.0.1` only with the public URL and the OAuth settings, and never with `--http-token-file`.
  Refusals are logged on stderr without token text.

- af2f2ad: `/cd <directory>` continues the conversation in another directory.

  - **A move is a new session in the target directory.** In the TUI, __PRODUCT_DISPLAY_NAME__ saves a copy of the
    conversation where the target's session store will find it, ends the current run through its
    normal end-of-life flow, and starts again in the target directory resuming that copy. The target's
    settings, trust decision, tools, skills and `AGENTS.md` apply, exactly as if __PRODUCT_DISPLAY_NAME__ had been
    launched there. The process boundary makes the move atomic, so no tool call can straddle it.
  - **The system prompt is kept as recorded**, so a provider's prompt cache survives. One appended
    `<workspace-move>` message tells the model the new directory, and which project instructions now
    apply.
  - **Refused** while a turn is running or a background task is still running, for a missing directory
    or the current one, and for a target a `Cd(...)` deny rule names.
  - **Access never widens:** a restricted session stays restricted after a move, and a trusted session
    takes the target's own trust decision.
  - New contracts: the `workspace-move` host action, `ICommandWorkspaceAdapter` /
    `IWorkspaceMoveRequest`, `InteractiveSession.moveWorkspace`, and the `workspaceMovedFrom` session
    option. The CLI's `--moved-from` and `--restricted-workspace` flags are internal.

- 267af5f: The execution containment seam states where tools run.

  - **`ISandboxClient.filesystem`** (`'shared' | 'separate'`, absent means `separate`).
    - With a **separate** filesystem (E2B, in-memory), every file tool goes through the sandbox, and
      `Glob`/`Grep`, which can only read the host, are withheld. Previously a remote sandbox still
      offered host-reading search tools beside sandbox-writing edit tools.
    - With a **shared** filesystem (OS-level confinement over the host's files), file tools stay on
      the host under the path guard, and only commands go through the sandbox.
  - **`describeExecutionContainment` / `routesFilesThroughSandbox`** name the containment (`host`,
    `sandbox-shared`, `sandbox-separate`) instead of inferring it from an absent value.
  - **`__PRODUCT_CLI_NAME__ doctor` reports `execution.containment`.** __PRODUCT_DISPLAY_NAME__ composes no sandbox today, so the
    doctor says shell commands run unconfined on the host and the permission rules are the only
    boundary. The CLI composition and the doctor read the same value.
  - **The `Agent` and `BackgroundProcess` tools no longer fall back to `process.cwd()`** when they
    were built without an execution root. They report an assembly error instead, as the file tools
    already did (ARCH-010).

- f336838: One permission evaluation order for every caller. The interactive session, background tasks and
  subagents used to run two different resolvers, so the same call could be decided differently
  depending on who made it. They now share `evaluatePermission`, and a background policy only adds a
  ceiling, an ask-everything flag and the task's own lists to it:

  deny → caller ceiling → unevaluable deny (ask) → never-auto-approve set (ask) → ask-everything →
  bypassPermissions → allow → mode.

  - **`ask` rules.** `permissions.ask` patterns always ask, in every mode including
    `bypassPermissions`. They are matched per command like a deny rule, and are validated at
    construction alongside `allow` and `deny`.
  - **Never auto-approved, bypass included:** removing a critical path with `rm`/`rmdir` (the root, a
    top-level directory, home, the working directory or a parent), and a modify-class write into
    `.git`, `.__PRODUCT_DISPLAY_NAME__`, `.claude`, `.agents`, `.mcp.json`, `.gitconfig`, `.npmrc` or a shell rc file.
    Files inside an isolated worktree (`$PRODUCT_PROJECT_STATE_DIR/worktrees/<name>/…`) are ordinary files. With no
    approver attached, an ask is a denial.
  - **A ceiling is checked before bypass and before any ask.** A subagent's `inherit-allowlist` ceiling
    is now the parent's _effective_ rules, read live at spawn: settings, preset lists and command
    auto-allows. It used to be the raw settings file. An unevaluable deny under a policy now asks,
    like everywhere else, where it used to deny outright; with no approver it is still a denial.
  - **Settings layers union `permissions.allow`**, as they already did `deny`. A checked-in project
    file no longer silently discards the user's allow list.
  - **Print mode, `createQuery()` and headless sessions default to `default` mode**, not
    `bypassPermissions`. They have no approver, so a call that would ask is denied. Pass
    `--permission-mode` / `permissionMode: 'bypassPermissions'` explicitly for unattended runs.

  **Breaking:**
  - `@robota-sdk/agent-core` removes `resolvePermissionByPolicy` and `TPermissionPolicyDecision` in
    favour of `projectPermissionPolicy` plus `evaluatePermission`'s new `context` argument.
  - `@robota-sdk/agent-framework` changes the settings merge rule for `permissions.allow`, and the
    default permission mode of `createQuery()` and headless sessions.

- 34e50f0: A new permission mode, `auto`, lets a model classifier approve or block what would otherwise prompt.

  - **What it decides:**
    - Reads and in-workspace edits run as in `acceptEdits`.
    - Commands and other calls the mode leaves open go to the classifier, a side call to the
      session's own model. It sees the call, the working directory and the git remotes, never the
      conversation.
    - A block reaches the model with its reason, so it can take another route.
  - **What still reaches a person, or is refused:**
    - Deny rules and background ceilings apply first.
    - `ask` rules, critical removals and protected paths ask a person.
    - After 3 refusals in a row (blocks, or no usable verdict), or 20 blocks in the session, the
      mode asks a person until one approves.
      With no one to ask, the call is denied.
  - **Allow rules:** in `auto` mode, allow rules that approve any command are set aside while the
    mode is on. Examples are `Bash(*)`, an interpreter (`Bash(python *)`), a package runner
    (`Bash(npm run *)`, `Bash(pnpm exec *)`), `Agent`, `ExecuteCommand` or `Computer`. Narrow
    rules still apply.
  - **Retry:** `/permissions` lists classifier blocks. `/permissions retry <n>` lets that exact call
    run once, unjudged, when the model tries it again.
  - **Turning it on and off:**
    - `--permission-mode auto`, `/mode auto` or `/permissions auto`.
    - An organization turns it off with `disableAutoMode` in the org policy.
  - **New contracts:**
    - `TPermissionMode` gains `'auto'`.
    - `allowRulesForAutoMode` and `isBroadExecutionAllowRule`.
    - `IPermissionClassifier` and `AutoModeGate`.
    - The `permissionClassifier` session option.
    - `Session.retryPermissionDenial`, and `retryDenial` on the permission-mode adapter.
    - The `'classifier'` denial reason.
    - `createModelPermissionClassifier`.
    - The `disableAutoMode` option on `createSession` and `IOrgPolicy`.

- 722e88a: Shell commands can run in an OS-level sandbox: bubblewrap on Linux and WSL2, Seatbelt on macOS.

  - **Confinement:** covers the command and every process it starts.
    - Writes are limited to the working directory, the temporary directories and
      `sandbox.filesystem.allowWrite`.
    - Agent, git-hook, MCP and shell configuration inside the workspace stays read-only.
    - `sandbox.filesystem.denyRead` hides paths from the command.
    - The network is on or off (`sandbox.network.enabled`).
  - **Modes:** `/sandbox` switches between `auto-allow`, `regular` and `off` for the next command and
    saves the choice.
    - In `auto-allow` (`sandbox.autoAllowBashIfSandboxed`), a confined command runs without a prompt
      in `default` and `acceptEdits`.
    - Deny rules, ask rules, critical removals and plan mode still apply first.
  - **Exclusions:** `sandbox.excludedCommands` run unconfined, through the ordinary permission path.
  - **When the sandbox cannot run:** a missing or unusable backend is reported at startup, in
    `__PRODUCT_CLI_NAME__ doctor` and in `/sandbox`, and commands then run unconfined.
    `sandbox.failIfUnavailable` refuses to start instead.
  - **New contracts:**
    - `OsSandboxClient`, `detectOsSandbox`, `bubblewrapArguments`, `seatbeltProfile`.
    - `ISandboxClient.wrapCommand` and `autoApproves`.
    - `IPermissionEvaluationContext.sandboxAutoApproved`.
    - The `commandSandbox` session option.
    - The `sandbox` settings key and the `sandbox` command host adapter.

- a5cc36e: `/permissions` shows the rules the session enforces and the calls it refused.

  - **Rules by source:** each allow, deny and ask rule the gate reads is listed under the settings file
    that declares it. Rules added by a CLI flag, a preset or a command are listed under "this session".
    A rule a settings file declares but the session does not enforce is not shown.
  - **Recent denials:** the latest refused calls, most recent first, with the reason: a rule or the
    mode, the user declining, or no one available to approve.
  - New contracts: `Session.getRecentPermissionDenials()`, `PermissionEnforcer.getRecentDenials()`,
    `IPermissionDenial`, the `permissionRules` host adapter (`createSettingsPermissionRulesAdapter`),
    and `getPermissionRules` / `listRecentDenials` on `ICommandPermissionModeAdapter`. Settings
    provenance now covers `permissions.ask`.

- b70fa3d: `__PRODUCT_CLI_NAME__ --safe-mode` starts a session with every customization off, to rule one out in one run.

  - **Off:** project and user instruction files, skills, custom commands, agent definitions, output
    styles, external presets, plugins, hooks from every settings layer, and MCP servers.
  - **Unchanged:** provider, model, built-in tools and permissions work as usual. Nothing on disk
    changes.
  - **Project access:** the project starts Restricted whatever its trust decision, so safe mode also
    runs in print and serve mode.
  - **Notice:** a line at startup says that safe mode is on.
  - **Embedders:** `startCli({ safeMode: true })` does the same as the flag.
  - **New framework option:** `skipConfiguredHooks` on interactive and headless sessions, also
    carried by the TUI and serve session options.

- 4dd45cc: `/peers` shows how each other local session's workspace relates to this one's: `same worktree`,
  `same repo`, `different repo`, or `workspace unknown`.

  A session now publishes a workspace claim with its rendezvous entry — the root commits reachable
  from HEAD, a SHA-256 of its normalized `origin` URL (never the URL itself), and the real path of its
  worktree — and re-reads it as it runs, so a first commit or a checkout does not leave it stale. The
  reader does not take the claim as written: it reads git at the claimed path itself, and a claim whose
  contents disagree is shown as `workspace claim mismatched, not believed` and relates to nothing. Those
  git reads are local-only and asynchronous, run only for the view that shows the relation (and for
  the sender of an incoming peer message), and are cached per announcement. The relation also reaches
  the peer-turn origin, computed by the receiver; a relation the sender put on the wire is discarded,
  and the admission never carries it.

  The relation is display and routing information only and is never an authorization input.

  Additive: `agent-interface-session-mobility` exports `TWorkspaceRelation` and gains the optional
  `IPeerOrigin.workspaceRelation`; `agent-framework`'s `ILocalPeerSummary` gains the optional
  `workspaceRelation` and `workspaceClaim`, and `ICommandLocalPeersAdapter` the optional
  `listWithWorkspace()`.

- 4c5148e: ARCH-005 Stage S2 — `__PRODUCT_CLI_NAME__` is now expressed as an `IProductProfile` and assembled by `assembleProduct`;
  the hand-wired composition root in `agent-cli` is gone.

  - **`@robota-sdk/agent-product`** — provider construction returns IN-KERNEL. `assembleProduct` builds the
    provider from `providerDefinitions` + the shell's already-resolved `providerSettings` via agent-core's
    pure `createProviderFromConfig`; `provider` is now an OPTIONAL injected override. Both are optional, so a
    Mode A profile can carry only `providerDefinitions`. The fold stays pure and IO-free — every
    settings/env/file read still happens in the shell. Adds `IAssembledProduct.buildRuntimeOptions`, the pure
    overlay `buildRuntime` delegates through, and `IAssembledProduct.providerDefinitions`.
    **Breaking for pre-release consumers:** `IProductProfile.providerDefinitions` is now required and
    `IProductProfile.provider` / `IAssembledProduct.provider` are now optional.
  - **`@robota-sdk/agent-framework`** — a scoped, additive session seam: `agentDefinitions` on
    `TInteractiveSessionOptions` / `ICreateSessionOptions`, composed into the built-in agent tier ahead of
    `BUILT_IN_AGENTS`, so capability-pack subagents actually reach the runtime. Precedence: discovered
    project/user definitions > injected > built-in. `AgentDefinitionLoader` now dedupes within that tier
    (first wins). Absent ⇒ unchanged behavior.
  - **`@robota-sdk/agent-transport` / `@robota-sdk/agent-transport-tui`** — forward the optional
    `agentDefinitions` through the headless and TUI channels so every __PRODUCT_DISPLAY_NAME__ surface carries the seam.
  - **`@robota-sdk/agent-cli`** — `__PRODUCT_CLI_NAME__`'s identity (branding, provider surface, presets,
    `packs: [codingPack]`, base command modules, injected transports/runners/subagent factory) is declared as
    data in a product profile and folded by `assembleProduct`. The coding command modules (`/shell`,
    `/editor`) now come from `pack-coding` rather than the base set, so the pack is load-bearing. What remains
    in the CLI is product-shell only: arg parsing, settings/file IO, terminal notices, first-run/init/
    `--configure`, memory + session-resume UX, and print/serve/TUI mode dispatch.

  End-user `__PRODUCT_CLI_NAME__` behavior is unchanged in substance — the assembled command-module set, provider surface,
  tool set, subagent roster, and preset resolution all match the pre-change assembly — with one accepted
  cosmetic delta: `/shell` and `/editor` now appear at the END of `/help` output and of the slash-command
  autocomplete popup rather than mid-list, because they arrive from `pack-coding` and both surfaces render in
  module-insertion order. Same commands, same behavior, different position.

- 37af5dc: ARCH-006 + ARCH-007 — the capability-pack TOOL axis reaches parity with the command and subagent axes,
  and `__PRODUCT_CLI_NAME__` consumes the composition kernel's RUNTIME SEAM instead of only its materials.

  - **`@robota-sdk/agent-framework` (ARCH-006)** — the default tool set is no longer hard-coded.
    `createSession` accepts `defaultTools`, which REPLACES the `createDefaultTools()` tier (`[]` suppresses
    it entirely) — the tool-axis mirror of NEUT-003's `builtInAgents` seam for subagents. The assembled
    list `defaultTools ⊕ additionalTools ⊕ goalTool` is now **deduplicated by tool name, first occurrence
    wins**, the same rule `AgentDefinitionLoader` applies within the subagent built-in tier. So a
    contributed tool with a NEW name is additive, a contributed tool that mirrors a framework default is
    deduped rather than listed twice, and a product can hand its whole tool surface to its capability
    packs. A name collision keeps the framework default and drops the contribution: the default tier is
    built WITH the session context (`cwd` supplies `agent-tools`' working-directory path guard, plus the
    sandbox client and retrieval adapter) and an already-constructed contribution carries none of it, so
    replacement is expressible only through the explicit `defaultTools` seam — never as a side effect of a
    collision. The edit-checkpoint wrap now covers the assembled set, so a pack-contributed `Write`/`Edit`
    is checkpointed too. Option threaded through `ICreateSessionOptions` / `IInitOptions` /
    `IInteractiveSessionStandardOptions`. Absent `defaultTools` and absent a duplicate name, every existing
    path is byte-identical.
  - **`@robota-sdk/agent-product` (ARCH-007)** — `buildRuntimeOptions` no longer overwrites a
    caller-supplied `commandModules`. A shell that has already narrowed the merged `base ⊕ packs` superset
    (as `__PRODUCT_CLI_NAME__` does with its preset's enabled/disabled delta) keeps that selection; the assembled set is
    overlaid only when the caller left it unset — the same rule `permissionMode` already followed.
  - **`@robota-sdk/agent-cli` (ARCH-007)** — `startCli` now routes through
    `product.buildRuntimeOptions(...)`. The shell resolves its own session inputs and the kernel lays the
    product-owned materials on top: the packs' tools (`additionalTools`), the packs' subagents
    (`agentDefinitions`), and the default preset's permission posture when `--permission-mode` left it
    unset. The hand-threaded `product.subagents` path and the three per-surface
    `args.permissionMode ?? resolvedPreset.permissionMode` expressions are gone — every surface binds to
    the one kernel result.

  End-user `__PRODUCT_CLI_NAME__` behavior is unchanged: the assembled command-module set, provider surface, tool set,
  subagent roster, preset resolution, and permission posture all match the pre-change assembly.

- 0116a29: ARCH-006 completion — __PRODUCT_DISPLAY_NAME__'s capability packs now OWN its tool surface, and `pack-coding` is built by a
  context-bound factory.

  - **`@robota-sdk/pack-coding` (BREAKING)** — the module-level `codingPack` constant is **removed** and
    replaced by `createCodingPack({ cwd, sandboxClient })`, with `cwd` **required**. This is a safety change,
    not a style one: `agent-tools` disarms its working-directory path guard when `cwd` is `undefined`, so a
    pack whose file tools are built with no options contributes an **unsandboxed** `Read`/`Write`/`Edit`.
    That was inert while `agent-framework` always supplied its own context-bound default tier, but ARCH-006
    lets a product hand the whole tool surface to its packs (`defaultTools: []`) — and a context-free pack in
    that position is a real hole. Keeping a zero-option export beside that seam would be a loaded gun, so it
    is gone rather than deprecated. Each call returns fresh instances bound to the supplied context, so two
    products in one process get independently-scoped file tools. Migration: replace `codingPack` with
    `createCodingPack({ cwd: process.cwd() })`.
  - **`@robota-sdk/agent-cli`** — `__PRODUCT_CLI_NAME__`'s packs are built from the shell's resolved `cwd`
    (`createProductCapabilityPacks({ cwd })`) before command setup, and the runtime seam passes
    `PRODUCT_PACKS_OWN_TOOL_SURFACE` (an empty `defaultTools`) so the framework's `createDefaultTools()` tier
    is REPLACED. Every tool __PRODUCT_DISPLAY_NAME__ runs now arrives from a capability pack: dropping a pack drops its tools,
    exactly as it already dropped its command modules and subagents.
  - **`@robota-sdk/agent-transport` / `@robota-sdk/agent-transport-tui`** — forward the optional
    `additionalTools` and `defaultTools` through the headless and TUI channels, mirroring the existing
    `agentDefinitions` pass-through, so print, serve and TUI carry an identical tool surface.

  End-user `__PRODUCT_CLI_NAME__` behavior is unchanged, including the security property: the real binary still answers a
  read outside the working directory with `Access denied: "…" is outside the working directory`.

- 7937c19: Split the `@robota-sdk/agent-provider` monolith into SDK-aligned leaf packages (ARCH-PROVIDER-002 Stage A). The single package that hard-bundled all three vendor SDKs (`@anthropic-ai/sdk`, `openai`, `@google/genai`) is **removed** and replaced by per-vendor leaves, each depending only on `@robota-sdk/agent-core` + its one SDK: `@robota-sdk/agent-provider-anthropic`, `@robota-sdk/agent-provider-openai`, `@robota-sdk/agent-provider-openai-compatible` (DeepSeek/Qwen/Gemma over the shared OpenAI-compatible base), `@robota-sdk/agent-provider-gemini` (+ a `./google` entry), and `@robota-sdk/agent-provider-bytedance` (media/video `IVideoGenerationProvider`). The aggregated `createDefaultProviderDefinitions()` now lives in the new `@robota-sdk/agent-builtin-providers` leaf.

  Migration: replace `@robota-sdk/agent-provider/<vendor>` imports with the corresponding `@robota-sdk/agent-provider-<vendor>` package (`/deepseek`, `/qwen`, `/gemma` → `@robota-sdk/agent-provider-openai-compatible`; `/google` → `@robota-sdk/agent-provider-gemini/google`), and import `createDefaultProviderDefinitions` from `@robota-sdk/agent-builtin-providers`. Consumers now pull only the vendor SDK(s) they actually use.

- 1e3f91a: CMD-004 Phase 2 Stage E (breaking, beta line): the legacy `TCommandEffect` union and
  `ICommandResult.effects` are DELETED. Commands emit the split contract directly —
  `hostActions` (session-executed via `ICommandHostAdapters`; works headless and remote) and
  `uiIntents` (requester-routed `ui_intent` session events with UI-neutral `show-*` names).
  Final carriers for the former notification effects: `session_renamed` and the new
  `history_cleared` are BROADCAST session events (forwarded to every WS surface, folded by the
  TUI transcript/title and the GUI reducer's new `sessionName`/transcript-reset state);
  `session-execution-started` rides `result.data.sessionExecution`; the plugin-registry refresh
  rides `result.data.pluginRegistryReloaded`. A mechanical grep floor
  (`command-effect-grep-floor.test.ts`) keeps `tui-requested`/`TCommandEffect`/`effects:` out of
  every `packages/*/src` production tree.
- 44393be: Add the `/remote-control` enable path (REMOTE-008 Stage B4-2b) — turn on P2P remote control locally, get
  a QR + link, and a paired device co-drives the SAME live session over pairing-gated WebRTC. The command
  is a declarative trigger returning `remote-control-enable-requested`/`-stop-requested` effects (SSOT
  agent-interface-transport) and reads state via a new `ICommandHostAdapters.remoteControl.getStatus()`;
  the TUI dispatches the effects to injected callbacks; all transport construction lives at the agent-cli
  composition root (`WsSignalingClient` + pairing-gated `WebRtcTransport`, relay URL from
  `transports.webrtc.options.relayUrl`, QR/link rendered into history). Fail-closed: no relay configured ⇒
  does nothing; pairing mismatch/timeout ⇒ the session is never exposed. Consumes REMOTE-007 so a paired
  remote owner answers their own permission/ask prompts over the WebRTC channel.
- 9f602df: Add user-supplied TURN fallback for remote control (REMOTE-010 / Stage E1) so P2P works behind symmetric
  NAT / restrictive firewalls. The host reads + validates `transports.webrtc.options.iceServers`/`forceTurn`
  at the agent-cli composition root (a fail-closed validator narrowing the untyped value → `IIceServer[]`;
  `IWebRtcTransportOptions.iceServers` widened to carry TURN `username`/`credential`), and the browser reads a
  validated `ice`/`forceTurn` pairing-URL query param (fail-closed decoder for the attacker-influenceable value;
  `forceTurn` → `iceTransportPolicy: 'relay'`) — both threaded into their `RTCPeerConnection`. `forceTurn` without
  a TURN server fails closed (else ICE gathers no candidates and silently never connects). Absent ICE config ⇒
  host-candidate-only, unchanged.

  (Bump target corrected during REL-023 triage: `@robota-sdk/agent-web-ui` was dissolved by GUI-006 (#1141, 2026-07-12) before this work was ever published; the browser-side ICE/`forceTurn` handling described here now lives in `@robota-sdk/agent-transport-webrtc-web`.)

- cbee54e: Surface unmatched preset command-module names instead of silently dropping them (INFRA-032). A preset `enabledCommandModules`/`disabledCommandModules` entry that matches no built command module — a short form like `"editor"` instead of `agent-command-editor`, or a typo — is now reported as a non-fatal notice on both the startup `--preset` path (CLI terminal) and the in-session `/preset` path (command result). Detection lives once in agent-framework's new pure `findUnknownModuleNames`, and agent-command's duplicate module filter now delegates to the framework's `selectCommandModules`; `createDefaultCommandModules` returns `{ modules, unknownModuleNames }`.

### Patch Changes

- 1698be4: A child-process subagent can no longer send the parent's provider credential to a different
  endpoint.

  - **Before spawning a child**, the parent compares every environment variable that decides where
    the provider connects or which credential it sends. If the child's environment differs, the job
    is refused before the credential leaves the parent. The error names the variable, never its
    value. The variables compared are:
    - the proxy and TLS variables;
    - the variables the provider's SDK reads, such as `OPENAI_BASE_URL`, `ANTHROPIC_AUTH_TOKEN` and
      the Vertex settings;
    - the credential's own variable.
  - **The child** repeats the check before it builds its provider. It builds that provider from the
    parent's effective connection exactly: it no longer fills in a base URL, options or a default
    credential from its own registry, and a credential reference that resolves to nothing is refused.
  - **Where the effective connection comes from:** the parent applies its own definition defaults
    (base URL, options). `profileName` is sent only when it names the connection actually sent.
  - **New contracts:**
    - `IProviderDefinition.destinationEnvironment`, declared by every built-in provider.
    - `createProviderFromExactProfile`, `connectionEnvironmentNames`,
      `findConnectionEnvironmentDivergence`, `sealConnectionEnvironment`,
      `verifyConnectionEnvironment` and `TRANSPORT_ENVIRONMENT`.
    - The start payload's `connectionCheck`.
    - The child-process runner's `providerDefinitions` option, now required: a provider with no
      definition there is refused, because its connection cannot be checked.

- 2711ec6: One broken skill or agent file no longer stops the session.

  Skill, command and agent definitions are shared with other hosts through `.claude`, and those hosts
  define fields of their own. The frontmatter decoder now validates only the fields __PRODUCT_DISPLAY_NAME__ owns and
  ignores the rest (nested `metadata` entries included); a malformed value of an owned field is still
  refused. A refused file is skipped with a single warning and still claims its name, so a
  lower-priority definition cannot stand in for it. An empty `argument-hint` reads as no hint. When
  initialization does fail, the session reports the cause to readiness probes instead of "not
  initialized", so the terminal shows the reason at once rather than a 15-second timeout.

  The terminal also stops printing type names for message-less telemetry records, keeps its own notices
  in place across a history sync so the following answer is not skipped, and CLI diagnostics print
  their context instead of `[object Object]`, through the console so Ink renders them above the frame.

- d157f4b: ARCH-008 — `__PRODUCT_CLI_NAME__` resolves presets through the composition kernel's per-call registry, so there is one
  preset resolution path instead of two.

  - **`@robota-sdk/agent-product`** — `IProductProfile` gains two optional fields. `presetRegistry` lets a
    consumer hand in an `IPresetRegistry` it already built (`createPresetRegistry`); when present the
    assembler ADOPTS that instance instead of building a second, equivalent one, so `product.presets` is
    that very object. This is the seam for a shell that must resolve a preset BEFORE it can build its
    profile — a preset can carry the `model` and `agentName` the profile is itself constructed from, so
    "resolve, then assemble" is a real ordering constraint. `presetContext` carries the override layers
    (`cliOverrides` / `explicit`) used when resolving `defaultPresetId`, so `product.defaultPreset` is the
    caller's full resolution rather than a variant missing its overrides. R8 is unaffected: the registry is
    still instance-scoped and no module-level state is read or mutated. Both fields are optional and the
    existing `presets` + `defaultPresetId` shape behaves exactly as before.
  - **`@robota-sdk/agent-cli`** — `resolveCliPreset` is replaced by `resolveShellPreset(externalPresets,
args, settingsPreset)`, which builds the per-call registry, resolves over it, and returns
    `{ registry, presetId, context, options }` as one value. `createSelectedProductProfile` takes that whole value,
    so the shell cannot hand the kernel a registry, id, or override context other than the ones it actually
    resolved with. `__PRODUCT_CLI_NAME__`'s startup path no longer reads `agent-preset`'s module-global resolver; that
    registry remains only as the in-session `/preset` DISCOVERY surface, which is executed inside the
    session and has no handle on the assembled product. Both surfaces are fed by the one
    `loadExternalPresets()` call, so they cannot disagree.

  End-user `__PRODUCT_CLI_NAME__` behavior is unchanged: the same preset resolves to the same options, external presets
  in `$PRODUCT_USER_STATE_DIR/presets/*.json` remain visible to both `--preset <id>` and `/preset`, and the assembled
  command-module set, provider surface, tool set, subagent roster, and permission posture are untouched.

- e82215f: **ARCH-011: replace the ambiguous transport lifecycle stub with executable conformance.**

  `ITransportAdapter` now requires a frozen `service | runner` lifecycle descriptor. `start()` resolves
  at the concrete transport's documented readiness boundary; start before attach and repeated active
  start reject a stable lifecycle error, repeated stop is safe, and stopped adapters can reattach and
  restart.

  Runner adapters launch separately and expose a typed terminal outcome through
  `waitForCompletion()`. The registry accepts base adapters, rejects duplicate names, keeps
  configuration as an optional capability, returns complete ordered records whose pending slots become
  registry-owned `abandoned` outcomes on stop/rollback, and exposes a real-runner-only first-failure
  wait. It serializes startup/stop, rejects active restart before mutation, and reverses partial startup
  from the currently failing adapter with typed safe rollback details. Runtime host and serve mode
  propagate real nonzero runner results without treating normal shutdown abandonment as failure.

  HTTP, MCP, both WebSocket adapters, WebRTC, and headless invoke one shared public conformance kit.
  The former `TuiTransport` export is removed because it ignored the attached session; use `renderApp`
  or `TuiInteractionChannel`, which honestly own their session lifecycle.

- 0c07176: **BREAKING — ARCH-021: child-process subagents compose the PRODUCT's surface, not imported defaults.**

  The child-process worker built its surface from `createDefaultProviderDefinitions()` and `createDefaultTools()` — a fixed six-vendor registry and the framework's default tool tier — while the composition root had already handed the runner the fully composed surface and the runner dropped it. So a product's custom providers and pack-contributed tools reached an **in-process** subagent and not a **child-process** one, and ARCH-006's landed invariant "every tool __PRODUCT_DISPLAY_NAME__ runs comes from a pack" was **false in the child**: dropping a pack did not drop its tools.

  This is the second finding at that line. ARCH-010 — judged BLOCKER, a subagent `Read` returning `/etc/hostname` — patched one argument there and left the reconstruction standing.

  ```ts
  // the port: what the product composes, stated by the composition root
  export interface ISubagentWorkerComposition {
    createTools(context: { readonly cwd: string }): IToolWithEventService[];
    readonly providerDefinitions: readonly IProviderDefinition[];
  }

  export function runSubagentWorkerMain(composition: ISubagentWorkerComposition): void;
  ```

  **Why a recipe and not a broker.** A composition cannot be projected across a process boundary because it is _code_: `createProvider` is a function and a tool carries `execute`. The two sound answers are to proxy the instances or to stop expressing the contract as instances. Proxying loses on containment — a proxied tool executes in the **parent**, bound to the parent's checkout, while a worktree-isolated child's execution root is a different directory — and a prior-art sweep found **no specification that defines a per-call working root for a proxied tool invocation** (MCP roots are session-scoped and pull-based). So the recipe crosses and the child builds an equivalent surface at its own root, which is what every comparable product does.

  **Per package, classified against each barrel:**

  - **`agent-subagent-runner` (major)** — `runSubagentWorkerMain` gains a **required** parameter; `ISubagentWorkerComposition` is added to the barrel; `ISubagentWorkerReadyMessage` gains `composedToolNames?`; and the `@robota-sdk/agent-provider-defaults` **dependency edge is removed**.
  - **`agent-cli` (patch)** — composition-root wiring plus one new internal `product/` module; no barrel change.

  **The structural guarantee reaches one axis, and the document says so.** Deleting the manifest edge makes the **provider** axis a compile error, because that package solely owns `createDefaultProviderDefinitions`. The **tool** axis cannot be cut the same way: `createDefaultTools` is barrel-exported by `agent-framework`, which this package must keep for `createSubagentSession`. That axis is held by a new `harness:scan` check instead — and it is the axis with the failure history, so claiming compile-time enforcement across both would have been an overclaim exactly where it matters. The cause (no defaults-aggregator leaf for the tool surface) is tracked as ARCH-035.

  **Fail closed on what a recipe cannot reproduce.** A recipe carries anything that is a pure function of (execution root, serialized payload, ambient durable state) — not a live, unrepeatable handle. Today that is `sandboxClient`, and it is reachable with public code (`E2BSandboxClient` and `InMemorySandboxClient` are both on `agent-tools`' barrel). The composition root now **refuses** to select the child-process runner in that case, naming the capability, rather than yielding a sandboxed parent with a host-tool child. Projection is tracked as ARCH-033.

  **Verified per run, not by construction.** The child declares its composed tool names in `ready`, so the built binary can be asked what it actually composed. Measured on the real artifact: `["Shell","Bash","Read","Write","Edit","Glob","Grep","WebFetch","WebSearch","AskUserQuestion"]` — `pack-coding`'s surface, from the product's own packs.

  **Also filed rather than folded in:** ARCH-034 (in-process and child-process subagents get different tool surfaces), ARCH-036 (`deps.builtInAgents` is dropped by the child-process path), SEC-009 (`apiKey` rides in the IPC start payload; comparable products use the child's environment).

- 4772067: **BREAKING — ARCH-031: the subagent seam is derived from its transport SSOT instead of copied.**

  One field family — what a subagent job IS — was declared three times as independent shapes and carried
  between them by six hand-written object literals that nothing checked for totality. A field added to
  either side had to be hand-copied at every hop, and a miss compiled clean as a silent no-op. TYPE-003
  named this cause and derived one hop; the next two changes each dropped a field at a hop it had skipped
  (CORE-025's permission policy, and ANALYTICS-001's `usage`, dropped in the very commit that added it).

  ```ts
  // now, in @robota-sdk/agent-interface-transport
  export type ISubagentSpawnRequest = Omit<IAgentBackgroundTaskRequest, 'kind'>;
  export type ISubagentJobResult = Omit<IBackgroundTaskResult, 'kind' | 'exitCode' | 'signalCode'>;
  ```

  All four projections collapse to spreads. `parentTaskId` and `providerProfile` now reach the runner
  because they exist on the source, not because someone remembered them.

  **Per package, classified against each barrel:**

  - **`agent-executor` (major)** — the barrel loses `ISubagentSpawnRequest` and `ISubagentJobResult` (they
    moved to their owner; re-publishing them here would be a pass-through re-export). `ISubagentJobStart`
    and `ISubagentJobHandle` rename `jobId` → `taskId`, `ISubagentJobStart` gains `worktree?`, and
    `ISubagentWorktreePrepareRequest` renames `jobId` → `taskId`.
  - **`agent-framework` (major)** — the barrel loses eleven type-only re-exports of `agent-executor`-owned
    types. They carried zero runtime values, so they bought none of the assembly convenience a runtime
    facade exists for, while making one field family look like it had three owners. Separately,
    `ISpawnAgentTaskRequest.permissionPolicy` goes optional → **required**.
  - **`agent-subagent-runner` (major)** — `ISubagentWorkerStartPayload` renames `jobId` → `taskId` and gains
    `worktree?`. This package is not in the item's declared `area:`; the audit that caught it is the reason
    it is here.
  - **`agent-interface-transport` (minor)** — two new barrel exports; nothing removed or renamed.
  - **`agent-core` (minor)** — **two** new barrel exports. `DEFAULT_BACKGROUND_PERMISSION_POLICY` is the
    intended one; collapsing the hand-listed permissions block to `export *` also surfaced
    `clearRegisteredToolArgumentKeys`, which the old list had omitted. It is documented as public rather
    than re-narrowed — a barrel that cannot fall out of step with its owner is the point of the collapse.
    Nothing was removed: all nine previously-listed permission types remain on the barrel.
  - **`agent-cli` (patch)** — migrated as the only in-repo implementer of `ISubagentWorktreeAdapter`; no
    barrel change.

  **`permissionPolicy` is now required at the spawn boundary**, and its default is one exported constant
  owned by the permission SSOT. It was previously applied as `?? 'inherit-allowlist'` in the middle of a
  projection, in **two** packages independently, with nothing keeping them equal — a security-relevant value
  whose default was declared twice. Every spawn site now states its own policy.

  **The worktree identity moved to the runner envelope.** It is runner-produced — the worktree does not
  exist when a caller builds a request — so it rides on `ISubagentJobStart.worktree` and crosses the IPC
  boundary there. The runner no longer also rewrites `request.cwd`, which had given ARCH-010's execution-root
  rule two carriers that could disagree. `branchName` **relocated rather than being deleted**: it has no
  reader in this repository today, and for a library that is not a reason to drop a legitimate contract.

  **Renames are consistent across the SPI** (`type` → `agentType`, `jobId` → `taskId`) rather than applied to
  one shape, which would have left two names for one identifier in a single file. The IPC validator's
  string-literal keys are now typed against the contract, so the next rename is a compile error instead of a
  runtime rejection of every start payload.

- 4f3c075: Assemble complete, verified package generations before switching build output; preserve the previous generation on build failure and pack only verified regular-file images. Include copied CLI web assets in affected-build ordering and artifact transfer. Preserve the CLI version in managed build paths. Public runtime contracts remain compatible (patch).
- 6fab98f: **BREAKING — DIST-006: the built `__PRODUCT_CLI_NAME__` binary could not spawn a subagent at all.**

  `/agent run` failed on every distributed build with `Subagent worker exited before result: exit code 1`. The child's real stderr was `Cannot find module '…/agent-cli/dist/node/child-process-subagent-worker.js'`. `getDefaultSubagentWorkerPath()` resolved the worker relative to its own `import.meta.url`; INFRA-028 bundles every workspace package into `agent-cli/dist/node/bin.js`, so at runtime that directory is **agent-cli's** dist, where the worker was never emitted. It worked from source, which is why nothing caught it.

  **Second occurrence of one cause.** `agent-subagent-runner/tsdown.config.ts` already carried a comment naming this exact failure: _"Without this entry the file never existed, so the child-process subagent silently failed from any dist build."_ That fix put the worker next to its OWN package's bundle; bundling then moved the resolver's notion of "next to me" one package along.

  **The defect was the function, not the missing file.** `getDefaultSubagentWorkerPath()` answered _"where is my worker file on disk?"_ from a library that cannot know — the answer is a property of the packaging step. Emitting the file where the resolver looks would have fixed **one of three shipped artifacts**: the npm bundle, but not the Bun single-file binaries published on every tag, nor the Electron desktop sidecar that embeds them. A compiled single-file executable has no sibling directory to emit into.

  ```ts
  // removed — a question no library can answer
  export function getDefaultSubagentWorkerPath(): string;

  // now: the composition root states how to start a copy of ITSELF
  export interface ISubagentWorkerEntry {
    readonly execPath: string;
    readonly args: readonly string[];
    readonly execArgv?: readonly string[];
  }
  ```

  `IChildProcessSubagentRunnerOptions.workerPath` → **`workerEntry`**, and the runner `spawn`s `execPath args… --__agent-subagent-worker` instead of forking a module path. `__PRODUCT_CLI_NAME__`'s own entry enters worker mode through the new `runSubagentWorkerMain()`, so **there is no second artifact and no path to get wrong**. The one seam satisfies all three shapes: a bundled Node build names the file it is executing, a `tsx` source run names the same and adds `--import tsx`, and a compiled binary names _nothing_ — `process.execPath` is the binary, and re-executing it re-enters its embedded entry.

  **Per package, classified against each barrel:**

  - **`agent-subagent-runner` (major)** — the barrel loses `getDefaultSubagentWorkerPath` (deleted, not renamed) and gains `SUBAGENT_WORKER_MODE_FLAG`, `isSubagentWorkerModeArgv`, `runSubagentWorkerMain`, `ISubagentWorkerEntry`. `IChildProcessSubagentRunnerOptions` renames `workerPath` → `workerEntry` and drops `execArgv` — it now has exactly one owner, on the entry descriptor. The separate `child-process-subagent-worker` bundle entry is gone.
  - **`agent-cli` (patch)** — composition-root wiring only; no barrel change.

  **Two things this also repairs, both found in review:**

  - **The child's stderr was discarded** (`stdio: [..., 'ignore', 'ipc']`), so a worker that died before its first IPC message reported only an exit code. That is why occurrence #2 had to be diagnosed by hand. It is now captured, bounded, and appended to the error, making the next occurrence self-reporting.
  - **A source run executed the BUILT worker, not the source worker**, because package `exports` resolve to `dist`. `resolveExecArgv`'s `--import tsx` branch was therefore dead code. Self-fork names the entry actually running, so source runs finally run source.

  **Verified against the artifacts, not from source:** the built `dist/node/bin.js` and a real `bun --compile` single-file binary each complete the worker IPC handshake (`{type:'ready'}`), each refuse a hand-typed flag with no IPC channel (exit 2, "Silence is not success" — measured on both), and the shipped bundle no longer contains the string `child-process-subagent-worker.js` — there is nothing left to look for.

- 1e40b5b: Move handoff source/destination orchestration and its contract from agent-framework to the session-mobility owner. Import `HandoffSource`, `HandoffDestination`, and their option types from `@robota-sdk/agent-interface-session-mobility`. Mobility now applies offer and authority decisions directly, while the CLI supplies wire effects and the session-record decoder. A successful offer no longer returns a mutable authority transaction.
- f3fe3db: The terminal renderer no longer reads `PRODUCT_SCREEN_READER_STARTUP_QUIET_MS` or
  `PRODUCT_SCREEN_READER_PREPARK_MS` from the process environment. SDK hosts calling `renderApp`
  directly should pass raw timing choices and diagnostic labels through the new optional
  `screenReaderPacing` render option. Without it, the renderer uses its existing 900 ms startup
  quiet period and 50 ms pre-write park when screen-reader mode is enabled. The __PRODUCT_DISPLAY_NAME__ CLI still
  reads the same environment variables and preserves their validation, bounds, and warnings.
- 724d5b6: The terminal renderer no longer reads `PRODUCT_IME_CURSOR` or `PRODUCT_TURN_MARKS` from the process environment. SDK hosts calling `renderApp` directly should pass cursor and turn-mark choices through the optional `terminalCapabilities` render option. Without a host choice, the renderer keeps its terminal and TTY defaults. The __PRODUCT_DISPLAY_NAME__ CLI still reads both environment variables and preserves its exact `1` and `0` overrides.
- c6c56a6: Move the concrete `GitWorktreeIsolationAdapter` (git CLI + filesystem I/O) out of the reusable
  `@robota-sdk/agent-executor` runtime-primitives package into the `@robota-sdk/agent-cli` composition
  root, restoring the executor's "creates no Git worktrees" boundary (ARL-02 / ARCH-FIX-024, INFRA-031).

  **Breaking (`@robota-sdk/agent-subagent-runner`):** `worktreeAdapter` is now a **required** option on
  `createChildProcessSubagentRunnerFactory` / `IChildProcessSubagentRunnerOptions`. The concrete git
  default (`createGitWorktreeIsolationAdapter()`) has been removed — inject the adapter at the composition
  root. `@robota-sdk/agent-executor` no longer exports `GitWorktreeIsolationAdapter`,
  `createGitWorktreeIsolationAdapter`, or `IGitWorktreeIsolationAdapterOptions` (the
  `ISubagentWorktreeAdapter` port and `WorktreeSubagentRunner` remain). CLI runtime behavior is unchanged.

- 4b76cfa: NEUT-005 (wave 2): restore an actionable context-capacity hint at the surface tier, neutrally. The zero-dependency `agent-core` layer emits a product-neutral hard-capacity notice and exposes the `IAgentConfig.contextCapacityHint` seam (wave 1). This wave wires that seam end-to-end without baking product vocabulary into a neutral library:

  - `agent-session`: `ISessionOptions.contextCapacityHint` is forwarded into the agent configuration factory, making the core seam reachable from the consuming layer.
  - `agent-framework`: new `deriveContextCapacityHint(commandModules)` derives the concrete remediation wording from the surface's OWN registered command set (names a registered `compact` command → `"Run /compact and retry."`; `undefined` when none, leaving the neutral core default). It is applied automatically in interactive session assembly across the TUI, print, and `--serve` surfaces.
  - `agent-cli`: the default command set registers `/compact`, so end users regain the actionable hint.
  - `agent-interface-transport`: reworded the `'allow-project'` permission comment so it no longer hardcodes a storage path (the location is owned by the consuming layer), matching the `agent-session` twin.

- 796ddb4: Use a neutral default MCP client name and let hosts supply their own protocol identity. __PRODUCT_DISPLAY_NAME__ CLI startup now explicitly supplies its prior `__PRODUCT_DISPLAY_NAME__-agent-mcp` name, preserving its initialize handshake; embedders relying on that implicit name can set `clientInfo` explicitly.
- e13c30c: MCP servers now publish a neutral submission tool by default. Hosts that need the previous
  `PRODUCT_submit` tool must pass `submitTool: { name: 'PRODUCT_submit', description: '...' }` to
  `createAgentMcpServer`, `createMcpTransport`, or `createMcpHttpHost`. The __PRODUCT_DISPLAY_NAME__ CLI supplies its
  existing name and description for both stdio and HTTP carriers.
- 90e7a10: The default background observer warning code and exported `OBSERVER_FAILURE_WARNING_CODE` value
  change from `PRODUCT_BACKGROUND_OBSERVER_FAILURE` to `BACKGROUND_OBSERVER_FAILURE`. Hosts matching
  the old warning code should match the new neutral code or provide `observerFailureWarningCode` in
  their background manager or session options. The __PRODUCT_DISPLAY_NAME__ CLI supplies its existing code explicitly
  across print, goal, serve, MCP, and TUI sessions.
- 2db1b97: Remote-control pairing binds to the negotiated DTLS certificate.

  - The Node host reads the remote fingerprint from the certificate the DTLS layer verified, not from the answer's
    SDP text, and builds the pairing gate once the DTLS handshake completes.
  - An SDP must advertise exactly one DTLS fingerprint. `extractDtlsFingerprint` now throws when two different
    fingerprints are present, and `extractDtlsFingerprintAttribute` returns the algorithm with the value.
  - A start takes one answer (host) and a connection takes one offer (browser client); a later description is
    ignored.

- fcb0da3: PAYLOAD-2153: make external-payload replay stable across Linux, macOS, and Windows.

  - Add the domain-free `@robota-sdk/agent-file-authority` leaf with bounded, root-relative reads over retained native handles and a typed, path-safe refusal taxonomy.
  - Route session replay and framework project reads through the shared authority while preserving their existing domain-specific budgets, integrity checks, and error mappings.
  - Expose the canonical safe session-id predicate through the framework facade so CLI exact-session lookup stays within the SDK package boundary.
  - Package the pinned native bridge in clean-installed Node CLI archives and exact-host standalone Bun binaries, refusing unsupported or mismatched targets before artifact mutation.

- 07b627f: A local peer can now be answered, and what its turn may do depends on where it runs.

  - `agent-core`: the permission evaluator takes a peer turn's authority as one more input
    (`IPermissionEvaluationContext.peerTurn`), decided after the deny list and ceiling and before
    bypass and allow rules. A peer on another host uses no tool. A peer on the same host may use an
    inspect-class tool that declares `workspacePaths`, only when every named location resolves inside
    the workspace and is not a credential (`isSecretPath`); write and execute tools are refused unless
    enabled, and then every use asks. A tool declaring `repliesToPeer` exists only in a peer turn and
    asks once the turn used another tool. New: `isToolAvailableInPeerTurn`, `TPeerReach`,
    `IPeerTurnAuthority`. `IRunOptions.withholdHostedTools` leaves a provider's hosted tools out of a
    run's requests (`nativeWebTools` with `false` withholds a hosted tool for one call).
  - `agent-tools`: `Read` and `Glob` declare the arguments that say where they look. `Grep` does not:
    it reads files it was never named, so a peer turn does not get it.
  - `agent-session`: `ISessionRunOptions.peerReach` makes a run a peer turn for the permission policy;
    every ask in it needs a fresh approval, and its requests carry no provider-hosted tool. `ISessionOptions.allowPeerChanges` enables write and execute
    tools for same-host peer turns.
  - `agent-interface-session`: `ISubmitOptions.peer` (`IPeerTurnContext`) carries a peer turn's reach,
    the message it answers and the session a reply goes to.
  - `agent-interface-session-mobility`: `IPeerMessage.inReplyTo` threads a conversation;
    `peerReachOf(admission)` maps admission to a reach.
  - `agent-framework`: a peer turn is offered what its origin allows, and a new `peer_reply` tool
    answers the peer that sent the message, threaded to it. The setting `peers.allowChanges` enables
    write and execute tools for same-host peer turns.
  - `agent-ui-terminal`: a permission prompt in a peer turn names the requesting peer.
  - `agent-cli`: incoming peer turns carry their reach and reply route; a conversation is limited in
    depth and in how often this session answers it, and a reply over a limit is not sent and the
    operator is told.
  - `agent-provider-anthropic`, `agent-provider-openai-compatible` (Qwen): a request whose
    `nativeWebTools` sets a hosted tool to `false` is sent without it.

- 5ccd1e9: Add the browser remote client (REMOTE-009 Stage D) — the P2P peer that opens the pairing URL and
  co-drives a live session over WebRTC. `agent-web-ui` gains a native-`WebSocket` signaling client, a
  fail-closed responder pairing gate (session exposed only after the DTLS-fingerprint-bound handshake
  accepts), an RTC data-channel session client with the same contract as the WS client, a
  fragment-injected `spa/remote.html` static entry, and the REMOTE-007 permission/ask render+answer
  (the paired owner answers its own prompts — local == remote) shared by both the WS and RTC clients. It
  reuses the isomorphic `@robota-sdk/agent-remote-pairing` leaf and takes no node/werift dependency.
  `agent-cli` removes the fabricated `__PRODUCT_DISPLAY_NAME__-remote://pair` client-URL default and fails closed when
  `transports.webrtc.options.clientUrl` is unset (no dead link).

  (Bump targets corrected during REL-023 triage: `@robota-sdk/agent-web-ui` was dissolved by GUI-006 (#1141, 2026-07-12) before this work was ever published; the browser client described here now lives in `@robota-sdk/agent-transport-webrtc-web` + `@robota-sdk/agent-remote-client`.)

- c7fa299: REMOTE-003 + REMOTE-006 (merged — net behavior; the interim deny-by-default gate never appeared in a
  published version): commands now carry an invocation source. A `'remote'` value is added to the command
  invocation source (SSOT relocated to `@robota-sdk/agent-interface-transport`, re-exported by
  `agent-framework`) and an optional `source` is threaded into
  `IInteractiveSession.executeCommand(name, args, source?)` (defaults to `'user'`, so all local callers are
  unchanged). The shared `createWsHandler` tags transport-origin commands `'remote'`. Policy: local == remote
  (owner principle) — pairing is the sole trust boundary, so a transport-origin command runs exactly as a
  locally-typed one under the universal permission system (permission modes + PermissionEnforcer + the
  ask/approval handler); `createDefaultRemoteCommandPolicy()` allows by default. The `IRemoteCommandPolicy`
  seam remains as an OPTIONAL, user-configured restriction, and the genuinely-remote WebRTC path stays
  pairing-gated.
- d19feda: Build a separate verified headless Bun artifact for the Electron desktop app. The full CLI binary and npm entry remain available; the desktop resource now copies the smaller presentation-free artifact while preserving the `--serve` wire and launch contract.
- 833afe1: Remove the remaining polynomial-ReDoS backtracking (SEC-003, CodeQL `js/polynomial-redos`) and stop the DTLS fingerprint binding to SDP free text.

  **`extractDtlsFingerprint` (agent-remote-pairing) — remote-reachable, pre-authentication.** Unlike the rest of this class, the SDP it parses arrives over the signaling relay, which the pairing design treats as untrusted, and it is parsed _before_ the channel-binding confirmation — on the browser peer, before `setRemoteDescription` too. Unanchored, `a=fingerprint:\S+\s+…` restarted from every offset in a non-space run: 5.0 s on a 400 KB SDP. It is now anchored to the start of an SDP line (`/^…/m`), which is linear and also stops the extractor from returning a value smuggled into another line's free text (`s=`, `i=`, an unrelated attribute) — text no DTLS stack reads, and which a relay controls. **Behaviour change:** a mid-line `a=fingerprint:` is no longer recognised. Every SDP a WebRTC stack emits puts the attribute at the start of its own line, so no real SDP is affected. A session-level line can still shadow a media-level one; that residual is recorded in the SEC-003 backlog.

  **Trailing-run trims (agent-framework, agent-cli, agent-tools).** `replace(/-+$/, '')`-shaped regexes have no start anchor, so the engine retried the run from every offset inside it and each retry rescanned to the end — 3.0 s at 100 K characters, ~50 s at 400 K. The memory topic sanitiser, the provider profile-name sanitiser, the model-command tool-name projection, the npm registry URL builder, the git-worktree path-segment sanitiser and the sandbox-root normaliser now use linear index scans (`trimEdgeChars` / `trimTrailingChars` in agent-framework, local helpers elsewhere), proven equivalent to the regexes they replace over every string of the relevant alphabet up to 12 characters.

  **Whitespace-ambiguity parsers (agent-framework).** The skill and agent-definition frontmatter list splitters used `/\s*,\s*/`, whose whitespace run overlapped nothing after it on a failed comma — 12.6 s on a 200 K run. They now split on `','`; the padding was already removed by the `.trim()` that follows, so the parsed lists are unchanged. The `.git` `gitdir:` pointer and the task-file open-item matcher used `\s*(.+)$` / `\s+(.+)$`, where `\s` and `.` both match a space; the capture is now pinned to start non-space, which accepts exactly the same inputs (verified exhaustively) and removes 14.5 s and 15.4 s worst cases.

  **`WebFetch` HTML-to-text (agent-tools) — carried no CodeQL alert.** Found by sweeping for the same shapes rather than the flagged lines, and the only quadratic here whose input is a live response body from an arbitrary URL. `<[^>]+>`, `<script[\s\S]*?</script>` and `<style…>` each restarted from every opener that had no terminator: 12.6 s on 200 KB of `<`, and the 5 MB the fetch allows would have taken hours. All three are now single-pass scans, verified character-for-character identical to the regexes over ~800 K generated inputs.

  Apart from the `extractDtlsFingerprint` anchoring noted above, no behaviour changes: every fix accepts the same inputs and produces the same values, and each ships an equivalence test pinning that.

- fde558e: Forward organization policy through TUI, print, and goal sessions so blocked commands are enforced consistently. Preserve print/goal preset generation, language, prompt-seed, and structured-response options through the headless channel, and guard declared session-capability projections against silent field loss.

## 3.0.0-beta.79

### Patch Changes

- Coordinated beta.79 release. Ships the natural-language workflow authoring feature and its
  follow-ups, all bundled into the published CLI:

  - **FLOW-007 `/workflows create "<description>"`** — author a workflow from natural language via the
    active provider, save it as a reusable `.workflows/<name>.json` artifact, and run it immediately;
    composes existing nodes and creates prompt-backed nodes on the fly; model-invocable so the agent can
    author + run from chat. Storage de-jargoned to a flat `.workflows/` layout with an injectable
    workspace.
  - Live-LLM hardening found by running against a real provider: the authoring call now threads the
    resolved model; the spec parser tolerates a Markdown code fence; authored prompt nodes inherit +
    persist the active provider; and the unit suite no longer makes real key-using calls (forces the
    no-key path + asserts detection), with real coverage isolated in an opt-in `test:live`.
  - **DATA-003** — the instant-node package now owns a runtime provider SSOT (`INSTANT_NODE_PROVIDERS`)
    and a symmetric persistence round-trip (`parsePersistedInstantNode` / `rehydrateInstantNode` +
    guards), removing duplicated provider lists and a hand-rolled, prompt-only reload path.

  (The DAG/workflow subsystem stays private and is bundled into the CLI; no new runtime `@robota-sdk`
  edge is added.)

## 3.0.0-beta.78

## 3.0.0-beta.77

### Patch Changes

- Updated dependencies
  - @robota-sdk/agent-core@3.0.0-beta.77
  - @robota-sdk/agent-command@3.0.0-beta.77
  - @robota-sdk/agent-executor@3.0.0-beta.77
  - @robota-sdk/agent-framework@3.0.0-beta.77
  - @robota-sdk/agent-provider@3.0.0-beta.77
  - @robota-sdk/agent-session-analytics@3.0.0-beta.77
  - @robota-sdk/agent-subagent-runner@3.0.0-beta.77
  - @robota-sdk/agent-transport@3.0.0-beta.77
  - @robota-sdk/agent-transport-tui@3.0.0-beta.77
  - @robota-sdk/agent-transport-ws@3.0.0-beta.77
  - @robota-sdk/agent-preset@3.0.0-beta.77

## 3.0.0-beta.76

### Patch Changes

- c0a6287: Relocate session feature logic out of the CLI shell and the transport (DQ-AUDIT-004):

  - Extract session-log timing analysis into the new `@robota-sdk/agent-session-analytics` package (pure analysis over canonical session records — no duplicate types, no file I/O). `agent-cli`'s `session analyze` command shrinks to thin wiring and loads records via the new `createUserSessionStore()` / existing `createProjectSessionStore()` framework facades.
  - Move LLM-based session auto-naming (`generateSessionName`) from `agent-transport/tui` into `agent-framework` (session-lifecycle owner); the TUI transport now invokes it through the framework.

- 9df3a88: Split the consolidated `@robota-sdk/agent-transport` package into per-concern transport packages (DQ-AUDIT-005) so unrelated heavy dependencies (React/Ink, ws, Hono, MCP SDK) no longer share one publishable unit and are not dragged into non-TUI consumers' graphs:

  - `@robota-sdk/agent-transport` — lean core: headless adapter + `TransportRegistry` + scripted-provider testing fixtures (no external runtime deps).
  - `@robota-sdk/agent-transport-tui` — React + Ink terminal UI.
  - `@robota-sdk/agent-transport-ws` — WebSocket transport + protocol (`agent-web-ui` now depends only on this for WS types).
  - `@robota-sdk/agent-transport-http` — Hono HTTP transport.
  - `@robota-sdk/agent-transport-mcp` — MCP server transport.

  The default transport-registry wiring (pre-registering `WsTransport`) moves to the CLI composition root, removing the core→ws edge.

- Updated dependencies
- Updated dependencies
- Updated dependencies [c0a6287]
- Updated dependencies [9df3a88]
- Updated dependencies
- Updated dependencies
- Updated dependencies [576af62]
  - @robota-sdk/agent-core@3.0.0-beta.76
  - @robota-sdk/agent-command@3.0.0-beta.76
  - @robota-sdk/agent-transport@3.0.0-beta.76
  - @robota-sdk/agent-transport-tui@3.0.0-beta.76
  - @robota-sdk/agent-session-analytics@3.0.0-beta.76
  - @robota-sdk/agent-framework@3.0.0-beta.76
  - @robota-sdk/agent-transport-ws@3.0.0-beta.76
  - @robota-sdk/agent-provider@3.0.0-beta.76
  - @robota-sdk/agent-subagent-runner@3.0.0-beta.76
  - @robota-sdk/agent-preset@3.0.0-beta.76

## 3.0.0-beta.75

### Patch Changes

- Agent preset system + live preset switching + context/history correctness fixes.

  - **Preset system (PRESET-001~017):** new `@robota-sdk/agent-preset` package layering framework
    assembly options into named, selectable profiles (`default`, `autonomous-builder`, `careful-reviewer`,
    `neutral-executor`) plus user-authored external presets loaded from `$PRODUCT_USER_STATE_DIR/presets/*.json`.
  - **Live preset switching:** `/preset` command (list + active marker + switch) and a TUI active-preset
    display. Switching live re-applies permission posture, model/effort, persona, command-module
    selection, parallel-subagents gating, and a self-verification system-prompt section via the single
    `applyPresetToSession` engine.
  - **CTX-001:** the TUI Context display + session auto-compact now use the accurate provider-based token
    estimate (system prompt + tool schemas included) instead of a crude history-only char heuristic.
  - **HIST-001:** conversation history is now append-only — removed the silent 100-message count cap that
    could drop early context; context size is managed solely by size-based compaction.

- Updated dependencies
  - @robota-sdk/agent-preset@3.0.0-beta.75
  - @robota-sdk/agent-framework@3.0.0-beta.75
  - @robota-sdk/agent-core@3.0.0-beta.75
  - @robota-sdk/agent-command@3.0.0-beta.75
  - @robota-sdk/agent-transport@3.0.0-beta.75
  - @robota-sdk/agent-subagent-runner@3.0.0-beta.75
  - @robota-sdk/agent-provider@3.0.0-beta.75

## 3.0.0-beta.74

### Patch Changes

- Updated dependencies
  - @robota-sdk/agent-framework@3.0.0-beta.74
  - @robota-sdk/agent-command@3.0.0-beta.74
  - @robota-sdk/agent-subagent-runner@3.0.0-beta.74
  - @robota-sdk/agent-transport@3.0.0-beta.74
  - @robota-sdk/agent-core@3.0.0-beta.74
  - @robota-sdk/agent-provider@3.0.0-beta.74

## 3.0.0-beta.73

### Patch Changes

- Updated dependencies [d4fd33f]
  - @robota-sdk/agent-transport@3.0.0-beta.73
  - @robota-sdk/agent-command@3.0.0-beta.73
  - @robota-sdk/agent-core@3.0.0-beta.73
  - @robota-sdk/agent-framework@3.0.0-beta.73
  - @robota-sdk/agent-provider@3.0.0-beta.73
  - @robota-sdk/agent-subagent-runner@3.0.0-beta.73

## 3.0.0-beta.72

### Patch Changes

- Updated dependencies
- Updated dependencies
  - @robota-sdk/agent-framework@3.0.0-beta.72
  - @robota-sdk/agent-transport@3.0.0-beta.72
  - @robota-sdk/agent-command@3.0.0-beta.72
  - @robota-sdk/agent-subagent-runner@3.0.0-beta.72
  - @robota-sdk/agent-core@3.0.0-beta.72
  - @robota-sdk/agent-provider@3.0.0-beta.72

## 3.0.0-beta.71

### Patch Changes

- fix(context): unify token estimation to single SSOT — status bar and /context list now use the same serialized JSON estimate
- Updated dependencies
  - @robota-sdk/agent-command@3.0.0-beta.71
  - @robota-sdk/agent-core@3.0.0-beta.71
  - @robota-sdk/agent-framework@3.0.0-beta.71
  - @robota-sdk/agent-provider@3.0.0-beta.71
  - @robota-sdk/agent-subagent-runner@3.0.0-beta.71
  - @robota-sdk/agent-transport@3.0.0-beta.71

## 3.0.0-beta.70

### Patch Changes

- Updated dependencies
  - @robota-sdk/agent-command@3.0.0-beta.70
  - @robota-sdk/agent-transport@3.0.0-beta.70
  - @robota-sdk/agent-framework@3.0.0-beta.70
  - @robota-sdk/agent-subagent-runner@3.0.0-beta.70
  - @robota-sdk/agent-core@3.0.0-beta.70
  - @robota-sdk/agent-provider@3.0.0-beta.70

## 3.0.0-beta.69

### Patch Changes

- Updated dependencies
  - @robota-sdk/agent-framework@3.0.0-beta.69
  - @robota-sdk/agent-command@3.0.0-beta.69
  - @robota-sdk/agent-subagent-runner@3.0.0-beta.69
  - @robota-sdk/agent-transport@3.0.0-beta.69
  - @robota-sdk/agent-core@3.0.0-beta.69
  - @robota-sdk/agent-provider@3.0.0-beta.69

## 3.0.0-beta.68

### Patch Changes

- Updated dependencies
  - @robota-sdk/agent-transport@3.0.0-beta.68
  - @robota-sdk/agent-command@3.0.0-beta.68
  - @robota-sdk/agent-core@3.0.0-beta.68
  - @robota-sdk/agent-framework@3.0.0-beta.68
  - @robota-sdk/agent-provider@3.0.0-beta.68
  - @robota-sdk/agent-subagent-runner@3.0.0-beta.68

## 3.0.0-beta.67

### Patch Changes

- CLIR: agent-cli layer separation, agent-framework interactive session improvements, subagent runner fix, TUI interface README
- Updated dependencies
  - @robota-sdk/agent-framework@3.0.0-beta.67
  - @robota-sdk/agent-subagent-runner@3.0.0-beta.67
  - @robota-sdk/agent-command@3.0.0-beta.67
  - @robota-sdk/agent-transport@3.0.0-beta.67
  - @robota-sdk/agent-core@3.0.0-beta.67
  - @robota-sdk/agent-provider@3.0.0-beta.67

## 3.0.0-beta.66

### Patch Changes

- refactor: CLI-001/002 — agent-cli layer separation and monorepo-wide readability lint rules
  - CLI-001: Extract startup phases into focused modules; enforce agent-cli layer separation
  - CLI-002: Apply import/order, consistent-type-imports, explicit-function-return-type, prefer-const, object-shorthand across all packages
  - Fix stale child-process-subagent-worker entry in agent-cli tsdown.config.ts (build fix)

- Updated dependencies
  - @robota-sdk/agent-framework@3.0.0-beta.66
  - @robota-sdk/agent-command@3.0.0-beta.66
  - @robota-sdk/agent-transport@3.0.0-beta.66
  - @robota-sdk/agent-subagent-runner@3.0.0-beta.66
  - @robota-sdk/agent-core@3.0.0-beta.66
  - @robota-sdk/agent-executor@3.0.0-beta.66
  - @robota-sdk/agent-provider@3.0.0-beta.66

## 3.0.0-beta.65

### Minor Changes

- feat(CMD-003): TUI command interaction — picker/confirm overlay on missing args
  - Add `command-interaction.ts` with `ITuiPickerInteraction`, `ITuiConfirmInteraction`, `TAnyTuiCommandInteraction` types
  - Add `CommandPicker` and `CommandConfirm` Ink overlay components
  - Extend `TCommandSelectionResult` with `open-interaction` variant in input-area-flow
  - `resolveEnterCommandSelection` opens interaction overlay when command has `onMissingArgs` and no args typed
  - `InputArea` accepts `resolveInteraction` prop; renders picker/confirm overlay when active
  - Add `resolveInteraction` to `IRenderOptions` / `App` / `render`
  - Add `TUI_COMMAND_INTERACTIONS` registry in `agent-cli` with mode/language/provider/exit/clear interactions
  - Fix `SlashAutocomplete` to show technical command name (`cmd.name`) instead of `displayName`

### Patch Changes

- Updated dependencies
  - @robota-sdk/agent-transport@3.0.0-beta.65
  - @robota-sdk/agent-command@3.0.0-beta.65
  - @robota-sdk/agent-core@3.0.0-beta.65
  - @robota-sdk/agent-executor@3.0.0-beta.65
  - @robota-sdk/agent-framework@3.0.0-beta.65
  - @robota-sdk/agent-interface-transport@3.0.0-beta.65
  - @robota-sdk/agent-provider@3.0.0-beta.65

## 3.0.0-beta.64

### Patch Changes

- Updated dependencies
  - @robota-sdk/agent-framework@3.0.0-beta.64
  - @robota-sdk/agent-command@3.0.0-beta.64
  - @robota-sdk/agent-transport@3.0.0-beta.64
  - @robota-sdk/agent-core@3.0.0-beta.64
  - @robota-sdk/agent-executor@3.0.0-beta.64
  - @robota-sdk/agent-interface-transport@3.0.0-beta.64
  - @robota-sdk/agent-provider@3.0.0-beta.64

## 3.0.0-beta.63

### Patch Changes

- Add --help / -h CLI flag to print usage information and exit
  - @robota-sdk/agent-core@3.0.0-beta.63
  - @robota-sdk/agent-framework@3.0.0-beta.63
  - @robota-sdk/agent-command-agent@3.0.0-beta.63
  - @robota-sdk/agent-command-background@3.0.0-beta.63
  - @robota-sdk/agent-command-compact@3.0.0-beta.63
  - @robota-sdk/agent-command-context@3.0.0-beta.63
  - @robota-sdk/agent-command-exit@3.0.0-beta.63
  - @robota-sdk/agent-command-help@3.0.0-beta.63
  - @robota-sdk/agent-command-language@3.0.0-beta.63
  - @robota-sdk/agent-command-memory@3.0.0-beta.63
  - @robota-sdk/agent-command-mode@3.0.0-beta.63
  - @robota-sdk/agent-command-model@3.0.0-beta.63
  - @robota-sdk/agent-command-permissions@3.0.0-beta.63
  - @robota-sdk/agent-command-plugin@3.0.0-beta.63
  - @robota-sdk/agent-command-provider@3.0.0-beta.63
  - @robota-sdk/agent-command-reset@3.0.0-beta.63
  - @robota-sdk/agent-command-rewind@3.0.0-beta.63
  - @robota-sdk/agent-command-session@3.0.0-beta.63
  - @robota-sdk/agent-command-statusline@3.0.0-beta.63
  - @robota-sdk/agent-provider-anthropic@3.0.0-beta.63
  - @robota-sdk/agent-provider-deepseek@3.0.0-beta.63
  - @robota-sdk/agent-provider-openai@3.0.0-beta.63
  - @robota-sdk/agent-provider-gemma@3.0.0-beta.63
  - @robota-sdk/agent-provider-gemini@3.0.0-beta.63
  - @robota-sdk/agent-transport-ws@3.0.0-beta.63
  - @robota-sdk/agent-transport-headless@3.0.0-beta.63
  - @robota-sdk/agent-command-settings@3.0.0-beta.63
  - @robota-sdk/agent-command-skills@3.0.0-beta.63
  - @robota-sdk/agent-command-user-local@3.0.0-beta.63
  - @robota-sdk/agent-interface-transport@3.0.0-beta.63
  - @robota-sdk/agent-provider-qwen@3.0.0-beta.63
  - @robota-sdk/agent-transport-tui@3.0.0-beta.63

## 3.0.0-beta.62

### Patch Changes

- Updated dependencies
  - @robota-sdk/agent-core@3.0.0-beta.62
  - @robota-sdk/agent-command-provider@3.0.0-beta.62
  - @robota-sdk/agent-provider-anthropic@3.0.0-beta.62
  - @robota-sdk/agent-provider-deepseek@3.0.0-beta.62
  - @robota-sdk/agent-provider-gemini@3.0.0-beta.62
  - @robota-sdk/agent-provider-gemma@3.0.0-beta.62
  - @robota-sdk/agent-provider-openai@3.0.0-beta.62
  - @robota-sdk/agent-provider-qwen@3.0.0-beta.62
  - @robota-sdk/agent-framework@3.0.0-beta.62
  - @robota-sdk/agent-command-agent@3.0.0-beta.62
  - @robota-sdk/agent-command-background@3.0.0-beta.62
  - @robota-sdk/agent-command-compact@3.0.0-beta.62
  - @robota-sdk/agent-command-context@3.0.0-beta.62
  - @robota-sdk/agent-command-exit@3.0.0-beta.62
  - @robota-sdk/agent-command-help@3.0.0-beta.62
  - @robota-sdk/agent-command-language@3.0.0-beta.62
  - @robota-sdk/agent-command-memory@3.0.0-beta.62
  - @robota-sdk/agent-command-model@3.0.0-beta.62
  - @robota-sdk/agent-command-permissions@3.0.0-beta.62
  - @robota-sdk/agent-command-plugin@3.0.0-beta.62
  - @robota-sdk/agent-command-reset@3.0.0-beta.62
  - @robota-sdk/agent-command-rewind@3.0.0-beta.62
  - @robota-sdk/agent-command-session@3.0.0-beta.62
  - @robota-sdk/agent-command-skills@3.0.0-beta.62
  - @robota-sdk/agent-command-statusline@3.0.0-beta.62
  - @robota-sdk/agent-command-user-local@3.0.0-beta.62
  - @robota-sdk/agent-transport-headless@3.0.0-beta.62
  - @robota-sdk/agent-transport-ws@3.0.0-beta.62

## 3.0.0-beta.61

### Minor Changes

- b7cb169: Add first-class DeepSeek API provider support and include it in the default CLI provider definitions.

### Patch Changes

- cfb8b5a: Clean up the CLI status bar by hiding the baseline default permission mode and removing the duplicate right-side thinking indicator.
- cc0223d: Add SDK-owned provider profile name suggestions, create model-derived profile keys during interactive setup, and show the active provider profile identity in the CLI status area.
- d97bdf2: Add provider-owned model catalog metadata, route `/model` suggestions through the active provider, and make `cli:dev` resolve the CLI workspace dependency closure through source export conditions.
- Updated dependencies [e243fb0]
- Updated dependencies [b7cb169]
- Updated dependencies [1c0d44c]
- Updated dependencies [36eb7a9]
- Updated dependencies [cc0223d]
- Updated dependencies [18fcc5b]
- Updated dependencies [d97bdf2]
- Updated dependencies [3bde012]
  - @robota-sdk/agent-framework@3.0.0-beta.61
  - @robota-sdk/agent-provider-deepseek@3.0.0-beta.61
  - @robota-sdk/agent-core@3.0.0-beta.61
  - @robota-sdk/agent-command-session@3.0.0-beta.61
  - @robota-sdk/agent-provider-anthropic@3.0.0-beta.61
  - @robota-sdk/agent-provider-gemini@3.0.0-beta.61
  - @robota-sdk/agent-provider-gemma@3.0.0-beta.61
  - @robota-sdk/agent-provider-openai@3.0.0-beta.61
  - @robota-sdk/agent-provider-qwen@3.0.0-beta.61
  - @robota-sdk/agent-command-provider@3.0.0-beta.61
  - @robota-sdk/agent-command-model@3.0.0-beta.61
  - @robota-sdk/agent-command-agent@3.0.0-beta.61
  - @robota-sdk/agent-command-background@3.0.0-beta.61
  - @robota-sdk/agent-command-compact@3.0.0-beta.61
  - @robota-sdk/agent-command-context@3.0.0-beta.61
  - @robota-sdk/agent-command-exit@3.0.0-beta.61
  - @robota-sdk/agent-command-help@3.0.0-beta.61
  - @robota-sdk/agent-command-language@3.0.0-beta.61
  - @robota-sdk/agent-command-memory@3.0.0-beta.61
  - @robota-sdk/agent-command-permissions@3.0.0-beta.61
  - @robota-sdk/agent-command-plugin@3.0.0-beta.61
  - @robota-sdk/agent-command-reset@3.0.0-beta.61
  - @robota-sdk/agent-command-rewind@3.0.0-beta.61
  - @robota-sdk/agent-command-statusline@3.0.0-beta.61
  - @robota-sdk/agent-transport-headless@3.0.0-beta.61
  - @robota-sdk/agent-command-skills@3.0.0-beta.61

## 3.0.0-beta.60

### Minor Changes

- 7439391: Add provider-neutral native web search/fetch capability contracts, explicit unsupported handling for OpenAI-compatible/LM Studio profiles, and local WebFetch/WebSearch permission/documentation alignment.

### Patch Changes

- 0c77089: Validate the merged active provider profile during CLI startup so higher-priority provider selections with missing API keys are not masked by unrelated valid settings files.
- 41ae788: Restore the CLI thinking indicator and add structured Agent tool batch provenance/count metadata.
- Updated dependencies [41ae788]
- Updated dependencies [3d6bdf6]
- Updated dependencies [7439391]
  - @robota-sdk/agent-framework@3.0.0-beta.60
  - @robota-sdk/agent-provider-gemini@3.0.0-beta.60
  - @robota-sdk/agent-core@3.0.0-beta.60
  - @robota-sdk/agent-session@3.0.0-beta.60
  - @robota-sdk/agent-provider-openai@3.0.0-beta.60
  - @robota-sdk/agent-provider-anthropic@3.0.0-beta.60
  - @robota-sdk/agent-provider-gemma@3.0.0-beta.60
  - @robota-sdk/agent-provider-qwen@3.0.0-beta.60
  - @robota-sdk/agent-command-agent@3.0.0-beta.60
  - @robota-sdk/agent-command-background@3.0.0-beta.60
  - @robota-sdk/agent-command-compact@3.0.0-beta.60
  - @robota-sdk/agent-command-context@3.0.0-beta.60
  - @robota-sdk/agent-command-exit@3.0.0-beta.60
  - @robota-sdk/agent-command-help@3.0.0-beta.60
  - @robota-sdk/agent-command-language@3.0.0-beta.60
  - @robota-sdk/agent-command-memory@3.0.0-beta.60
  - @robota-sdk/agent-command-mode@3.0.0-beta.60
  - @robota-sdk/agent-command-model@3.0.0-beta.60
  - @robota-sdk/agent-command-permissions@3.0.0-beta.60
  - @robota-sdk/agent-command-plugin@3.0.0-beta.60
  - @robota-sdk/agent-command-provider@3.0.0-beta.60
  - @robota-sdk/agent-command-reset@3.0.0-beta.60
  - @robota-sdk/agent-command-rewind@3.0.0-beta.60
  - @robota-sdk/agent-command-session@3.0.0-beta.60
  - @robota-sdk/agent-command-statusline@3.0.0-beta.60
  - @robota-sdk/agent-transport-headless@3.0.0-beta.60

## 3.0.0-beta.59

### Patch Changes

- @robota-sdk/agent-framework@3.0.0-beta.59
- @robota-sdk/agent-command-agent@3.0.0-beta.59
- @robota-sdk/agent-transport-headless@3.0.0-beta.59
- @robota-sdk/agent-core@3.0.0-beta.59
- @robota-sdk/agent-session@3.0.0-beta.59
- @robota-sdk/agent-provider-anthropic@3.0.0-beta.59
- @robota-sdk/agent-provider-openai@3.0.0-beta.59
- @robota-sdk/agent-provider-gemma@3.0.0-beta.59
- @robota-sdk/agent-provider-gemini@3.0.0-beta.59
- @robota-sdk/agent-provider-qwen@3.0.0-beta.59

## 3.0.0-beta.58

### Patch Changes

- Refresh package docs and __PRODUCT_DISPLAY_NAME__.io content for the beta 57 feature set.
- Updated dependencies
  - @robota-sdk/agent-command-agent@3.0.0-beta.58
  - @robota-sdk/agent-core@3.0.0-beta.58
  - @robota-sdk/agent-provider-gemini@3.0.0-beta.58
  - @robota-sdk/agent-provider-gemma@3.0.0-beta.58
  - @robota-sdk/agent-provider-qwen@3.0.0-beta.58
  - @robota-sdk/agent-framework@3.0.0-beta.58
  - @robota-sdk/agent-session@3.0.0-beta.58
  - @robota-sdk/agent-transport-headless@3.0.0-beta.58
  - @robota-sdk/agent-provider-anthropic@3.0.0-beta.58
  - @robota-sdk/agent-provider-openai@3.0.0-beta.58

## 3.0.0-beta.57

### Minor Changes

- b80e51e: Add SDK-owned automatic project memory capture, approval review, bounded retrieval, and session-log provenance.
- f61e2cb: Add Qwen provider-owned Responses API support for built-in web search/fetch tools and pass provider-owned profile options through generic CLI/runtime configuration.

### Patch Changes

- 16c3b6f: Persist and render provider-neutral per-turn usage summaries with pre-send context updates in CLI sessions.
- d3bcc0e: Move the active status indicator into the primary status-bar scan path with deterministic tool, thinking, background, queued, and idle priority.
- 4eca470: Render command tool output as bounded transcript previews and persist tool result metadata in SDK tool summaries.
- 1cfdce9: Add SDK-owned edit checkpointing for Write/Edit tool mutations with `/rewind` list and code restore commands.
- 90a2802: Render Edit tool summaries as context-aware diff hunks with structured truncation metadata.
- 26a1718: Preserve and render Edit tool diff metadata in persisted CLI tool summaries.
- 3509f1d: Add canonical Gemini provider package and keep the Google provider package as a compatibility wrapper.
- 8e056b1: Adopt Ink 7 paste and window-size hooks for CJK-aware input handling.
- 7e9e81c: Render background work as compact one-level tree rows with shared formatting and bounded previews.
- Updated dependencies [16c3b6f]
- Updated dependencies [b80e51e]
- Updated dependencies [4eca470]
- Updated dependencies [1cfdce9]
- Updated dependencies [90a2802]
- Updated dependencies [26a1718]
- Updated dependencies [3509f1d]
- Updated dependencies [e504d30]
- Updated dependencies [f61e2cb]
- Updated dependencies [0e0e533]
- Updated dependencies [822a78b]
- Updated dependencies [9817f99]
  - @robota-sdk/agent-core@3.0.0-beta.57
  - @robota-sdk/agent-session@3.0.0-beta.57
  - @robota-sdk/agent-framework@3.0.0-beta.57
  - @robota-sdk/agent-provider-gemini@3.0.0-beta.57
  - @robota-sdk/agent-provider-qwen@3.0.0-beta.57
  - @robota-sdk/agent-provider-anthropic@3.0.0-beta.57
  - @robota-sdk/agent-provider-gemma@3.0.0-beta.57
  - @robota-sdk/agent-provider-openai@3.0.0-beta.57
  - @robota-sdk/agent-command-agent@3.0.0-beta.57
  - @robota-sdk/agent-transport-headless@3.0.0-beta.57

## 3.0.0-beta.56

### Patch Changes

- Updated dependencies
  - @robota-sdk/agent-core@3.0.0-beta.56
  - @robota-sdk/agent-provider-anthropic@3.0.0-beta.56
  - @robota-sdk/agent-provider-gemma@3.0.0-beta.56
  - @robota-sdk/agent-provider-openai@3.0.0-beta.56
  - @robota-sdk/agent-framework@3.0.0-beta.56
  - @robota-sdk/agent-session@3.0.0-beta.56
  - @robota-sdk/agent-command-agent@3.0.0-beta.56
  - @robota-sdk/agent-transport-headless@3.0.0-beta.56

## 3.0.0-beta.55

### Patch Changes

- 38a72bf: fix: resolve ESLint tsconfig parsing errors and improve pnpm CI reliability
  - Add tsconfig.eslint.json to all packages for per-package ESLint runs
  - Migrate typecheck from pnpm -r exec tsc to per-package typecheck scripts
  - Add --if-present to all recursive pnpm run scripts
  - Fix React type imports, dynamic imports in tests, Express.Multer types

- Updated dependencies [38a72bf]
  - @robota-sdk/agent-core@3.0.0-beta.55
  - @robota-sdk/agent-framework@3.0.0-beta.55
  - @robota-sdk/agent-session@3.0.0-beta.55
  - @robota-sdk/agent-provider-anthropic@3.0.0-beta.55
  - @robota-sdk/agent-transport-headless@3.0.0-beta.55

## 3.0.0-beta.54

### Patch Changes

- fix: resolve all typecheck errors across packages
- Updated dependencies
  - @robota-sdk/agent-session@3.0.0-beta.54
  - @robota-sdk/agent-framework@3.0.0-beta.54
  - @robota-sdk/agent-core@3.0.0-beta.54
  - @robota-sdk/agent-provider-anthropic@3.0.0-beta.54
  - @robota-sdk/agent-transport-headless@3.0.0-beta.54

## 3.0.0-beta.53

### Patch Changes

- refactor: monolith decomposition — all agent-\* files under 300 lines
- fix: PR #69 code review — session resume tool messages, type SSOT, fork isolation, settings crash, Notification removal, chat validation
- Updated dependencies
- Updated dependencies
  - @robota-sdk/agent-core@3.0.0-beta.53
  - @robota-sdk/agent-framework@3.0.0-beta.53
  - @robota-sdk/agent-session@3.0.0-beta.53
  - @robota-sdk/agent-provider-anthropic@3.0.0-beta.53
  - @robota-sdk/agent-transport-headless@3.0.0-beta.53

## 3.0.0-beta.52

### Patch Changes

- fix: paste at cursor position + cursor moves to end of pasted label + cursorHint prop
  - @robota-sdk/agent-core@3.0.0-beta.52
  - @robota-sdk/agent-session@3.0.0-beta.52
  - @robota-sdk/agent-framework@3.0.0-beta.52
  - @robota-sdk/agent-provider-anthropic@3.0.0-beta.52
  - @robota-sdk/agent-transport-headless@3.0.0-beta.52

## 3.0.0-beta.51

### Patch Changes

- feat: debounce streaming text rendering (300ms) to reduce CPU load
  - @robota-sdk/agent-core@3.0.0-beta.51
  - @robota-sdk/agent-session@3.0.0-beta.51
  - @robota-sdk/agent-framework@3.0.0-beta.51
  - @robota-sdk/agent-provider-anthropic@3.0.0-beta.51
  - @robota-sdk/agent-transport-headless@3.0.0-beta.51

## 3.0.0-beta.50

### Patch Changes

- fix: reinsert repository/homepage/bugs in correct field order
- Updated dependencies
  - @robota-sdk/agent-framework@3.0.0-beta.50
  - @robota-sdk/agent-transport-headless@3.0.0-beta.50
  - @robota-sdk/agent-core@3.0.0-beta.50
  - @robota-sdk/agent-session@3.0.0-beta.50
  - @robota-sdk/agent-provider-anthropic@3.0.0-beta.50

## 3.0.0-beta.49

### Patch Changes

- fix: add repository, homepage, bugs metadata to all publishable packages
- Updated dependencies
  - @robota-sdk/agent-framework@3.0.0-beta.49
  - @robota-sdk/agent-transport-headless@3.0.0-beta.49
  - @robota-sdk/agent-core@3.0.0-beta.49
  - @robota-sdk/agent-session@3.0.0-beta.49
  - @robota-sdk/agent-provider-anthropic@3.0.0-beta.49

## 3.0.0-beta.48

### Patch Changes

- fix: record individual tool-start/tool-end in history + fix streaming tool display
  - Individual tool-start/tool-end events recorded as IHistoryEntry for persistence
  - TuiStateManager.onToolEnd uses findIndex (first match only, not all with same name)
  - MessageList hides tool-start/tool-end entries (not rendered as System:)

- Updated dependencies
  - @robota-sdk/agent-framework@3.0.0-beta.48
  - @robota-sdk/agent-transport-headless@3.0.0-beta.48
  - @robota-sdk/agent-core@3.0.0-beta.48
  - @robota-sdk/agent-session@3.0.0-beta.48
  - @robota-sdk/agent-provider-anthropic@3.0.0-beta.48

## 3.0.0-beta.47

### Minor Changes

- feat: ITransportAdapter unified interface + headless transport + CLI adapter pattern
  - ITransportAdapter interface in agent-sdk (name, attach, start, stop)
  - InteractiveSession.attachTransport(transport) method
  - createHttpTransport, createWsTransport, createMcpTransport, createHeadlessTransport factories
  - CLI print mode uses adapter pattern: session.attachTransport(transport)
  - agent-transport-headless: text/json/stream-json output, stdin pipe, exit codes
  - --output-format, --system-prompt, --append-system-prompt CLI flags

### Patch Changes

- Updated dependencies
  - @robota-sdk/agent-framework@3.0.0-beta.47
  - @robota-sdk/agent-transport-headless@3.0.0-beta.47
  - @robota-sdk/agent-core@3.0.0-beta.47
  - @robota-sdk/agent-session@3.0.0-beta.47
  - @robota-sdk/agent-provider-anthropic@3.0.0-beta.47

## 3.0.0-beta.46

### Minor Changes

- feat: session continue/resume — persist, restore, and switch sessions
  - ISessionRecord.history field (required) for UI timeline restoration
  - Session.injectMessage() for AI context restoration on resume
  - InteractiveSession: sessionStore, resumeSessionId, forkSession, getName/setName
  - CLI: --continue, --resume, --fork-session, --name flags
  - TUI: /resume (session picker), /rename (session naming)
  - ListPicker generic component with viewport scrolling
  - Session name display: input border title, terminal title, StatusBar
  - Session picker: cwd filtering, date+time, response preview
  - React key remount for instant session switching

### Patch Changes

- Updated dependencies
  - @robota-sdk/agent-session@3.0.0-beta.46
  - @robota-sdk/agent-framework@3.0.0-beta.46
  - @robota-sdk/agent-core@3.0.0-beta.46
  - @robota-sdk/agent-provider-anthropic@3.0.0-beta.46

## 3.0.0-beta.45

### Patch Changes

- Updated dependencies
  - @robota-sdk/agent-framework@3.0.0-beta.45
  - @robota-sdk/agent-core@3.0.0-beta.45
  - @robota-sdk/agent-provider-anthropic@3.0.0-beta.45

## 3.0.0-beta.44

### Patch Changes

- feat: IHistoryEntry universal history architecture + test quality cleanup
  - IHistoryEntry as universal history type across all 4 packages (core → sessions → sdk → cli)
  - Tool summary stored as event entry in history (category: 'event', type: 'tool-summary')
  - TuiStateManager pure TypeScript class for CLI rendering state
  - MessageList renders IHistoryEntry[] with Tool:/System:/You:/__PRODUCT_DISPLAY_NAME__: labels
  - Display order fixed: Tool → __PRODUCT_DISPLAY_NAME__ (both streaming and abort)
  - Remove 25 tautological, duplicate, and hardcoded tests

- Updated dependencies
  - @robota-sdk/agent-core@3.0.0-beta.44
  - @robota-sdk/agent-framework@3.0.0-beta.44
  - @robota-sdk/agent-provider-anthropic@3.0.0-beta.44
