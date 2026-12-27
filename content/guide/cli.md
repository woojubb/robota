# CLI Reference

`__PRODUCT_CLI_NAME__` is the coding-capable terminal interface in `@robota-sdk/agent-cli`, part of
Robota's environment for building and using agents. It supports the direction of
[our agents developing and advancing our agents](__PROJECT_REPOSITORY_URL__/blob/develop/VISION.md),
while this reference describes current behavior. It uses the same libraries you can embed: `@robota-sdk/agent-framework` runs the
session, `@robota-sdk/agent-product/command` supplies the slash commands, and `@robota-sdk/agent-ui-terminal`
draws the terminal UI. It reads Claude Code conventions where they exist (`CLAUDE.md`, `.claude/`
settings, skills, commands and plugins), so much of a project's Claude Code setup carries over.

This page is the reference for the whole CLI: how to start it, every option, every subcommand and
every slash command. Topics with their own guide get a short summary here and a link.

## Install and first run

`__PRODUCT_CLI_NAME__` needs Node.js 22.12.0 or newer.

```bash
npx @robota-sdk/agent-cli             # try it without installing
npm install -g @robota-sdk/agent-cli  # install the `__PRODUCT_CLI_NAME__` command
```

### Connect a provider

On the first start in an interactive terminal, `__PRODUCT_CLI_NAME__` offers an OpenRouter browser
connection, an API key, a free Gemini key, or a local model (it walks you through LM Studio; Ollama and llama.cpp
are set up as in [Local LLMs](./local-llm.md)), then asks for the
provider's settings and a response language, and saves a provider profile to
`<user-state>/settings.json`. If `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `DASHSCOPE_API_KEY` or
`DEEPSEEK_API_KEY` or `OPENROUTER_API_KEY` is set and no profile exists, it starts with that provider's default model and
skips setup.

For OpenRouter, choose **Browser** to approve access and let Robota issue, receive and save the API key
automatically. **API key** remains available immediately, including in SSH sessions and containers.
The App uses the same two methods. Browser setup requires a callback to Robota on the same host;
see [OpenRouter setup](./providers.md#connect-openrouter-in-the-cli-or-app). Use
`/provider reconnect <profile>` to replace a connection; `/provider edit <profile>` keeps its saved
credential while changing settings such as the model.

To set up a provider without the prompts (for example in a script):

```bash
__PRODUCT_CLI_NAME__ --configure                    # the interactive setup, at any time
__PRODUCT_CLI_NAME__ --configure-provider work --type anthropic --model claude-sonnet-4-6 \
  --api-key-env ANTHROPIC_API_KEY --set-current
__PRODUCT_CLI_NAME__ --configure-provider local --type gemma --base-url http://localhost:1234/v1 \
  --model <model> --api-key lm-studio --set-current
__PRODUCT_CLI_NAME__ --configure-provider router --type openrouter --model anthropic/claude-sonnet-4.6 \
  --api-key-env OPENROUTER_API_KEY --set-current
```

`--type` is one of `anthropic`, `openai`, `gemini` (alias `google`), `gemma` (any OpenAI-compatible
local server), `qwen`, `deepseek`, `openrouter`, `groq` or `vercel-ai-gateway`. `--api-key-env` stores a reference to an environment variable
instead of the key itself. `--settings-scope user|project-local` chooses which settings file receives
the profile. See [Local LLM Setup](./local-llm.md) for local servers and
[Providers](./providers.md) for what each provider supports.

### Set up a project

```bash
__PRODUCT_CLI_NAME__ trust --yes     # trust this folder so its settings, hooks, skills and plugins load
__PRODUCT_CLI_NAME__ init            # write AGENTS.md and <project-state>/settings.json
```

`init` works only in a trusted folder. It also writes `<project-state>/.gitignore` so session records,
logs, checkpoints and `settings.local.json` stay out of Git, and offers to carry over
`.claude/settings.json` when the folder has a `.claude/` directory. When both `AGENTS.md` and
`<project-state>/settings.json` already exist it asks before replacing them; `--yes` (or `CI=true`)
answers no. It needs Linux, the one platform where Robota can prove that a write under the project stays
inside it; on any other platform it says so and exits with status 1 before writing anything, so create
`AGENTS.md` and `<project-state>/settings.json` yourself and set up a provider with
`__PRODUCT_CLI_NAME__ --configure`.

`__PRODUCT_CLI_NAME__` loads a project's own configuration only from a folder you trust. Starting the terminal UI in
a folder you have not decided about asks first: trust it, start Restricted (project content not
loaded), or cancel. Print mode, `--goal`, `--serve`, `__PRODUCT_CLI_NAME__ daemon` and background sessions cannot
ask, so they refuse an untrusted folder with a message that names `__PRODUCT_CLI_NAME__ trust --yes`. All of them
also accept `--restricted-workspace`, which starts Restricted instead (for example
`__PRODUCT_CLI_NAME__ daemon start --restricted-workspace`). `__PRODUCT_CLI_NAME__ --serve --open` run at a terminal asks
there instead of refusing, and the desktop app asks in its window before it starts the daemon. Use
`__PRODUCT_CLI_NAME__ trust` (or `__PRODUCT_CLI_NAME__ trust status`, with
`--json` for one JSON line) to see the current decision and `__PRODUCT_CLI_NAME__ trust revoke` to withdraw it.
Granting trust always needs a person at a terminal, even with `--yes`.

## Ways to run it

| Invocation                                        | What it does                                                            |
| ------------------------------------------------- | ----------------------------------------------------------------------- |
| `__PRODUCT_CLI_NAME__`                            | Interactive terminal UI                                                 |
| `__PRODUCT_CLI_NAME__ "prompt"`                   | Interactive terminal UI with the prompt typed in, not yet sent          |
| `__PRODUCT_CLI_NAME__ -p "prompt"`                | Print mode: one prompt, the answer on stdout, then exit                 |
| `__PRODUCT_CLI_NAME__ --goal "objective"`         | Pursue an objective across turns without a person, then exit            |
| `__PRODUCT_CLI_NAME__ --serve [--open]`           | Headless runtime over a loopback WebSocket; `--open` also opens the GUI |
| `__PRODUCT_CLI_NAME__ --attach`                   | Full terminal UI on this folder's running daemon                        |
| `__PRODUCT_CLI_NAME__ session start --background` | A supervised session that outlives the terminal                         |
| `__PRODUCT_CLI_NAME__ mcp serve`                  | Serve one session to an MCP client                                      |
| `__PRODUCT_CLI_NAME__ acp`                        | Run as an agent for an editor over the Agent Client Protocol            |

### Print mode

Print mode (`-p`) runs one prompt without the terminal UI and exits. stdout carries only the answer
(or JSON), so it is safe to capture.

```bash
__PRODUCT_CLI_NAME__ -p "Explain this error"
__PRODUCT_CLI_NAME__ -p "Summarize the project" --output-format json
__PRODUCT_CLI_NAME__ -p "Write a function" --output-format stream-json
__PRODUCT_CLI_NAME__ -p "Review this diff" --bare          # without AGENTS.md, CLAUDE.md or plugins
```

Put the prompt after `--` when it comes from somewhere you do not control (an issue body, a file):
everything after `--` is the prompt, even text that starts with `-` or is exactly a subcommand's name,
such as `init`.

```bash
__PRODUCT_CLI_NAME__ -p --output-format json -- "$ISSUE_TITLE"
```

`--output-format json` prints one object such as
`{ "type": "result", "result": "...", "session_id": "...", "subtype": "success" }`.
`stream-json` prints one JSON object per line as the answer streams, then the result.

With `-p` and no prompt argument, the whole prompt is read from stdin. A prompt argument takes
precedence and stdin is then not read, so put the instruction and the input on stdin together:

```bash
echo "Explain what a monorepo is" | __PRODUCT_CLI_NAME__ -p
{ echo "What went wrong in this log?"; cat error.log; } | __PRODUCT_CLI_NAME__ -p
{ echo "Review this diff:"; git diff; } | __PRODUCT_CLI_NAME__ -p --output-format json
```

Other print-mode options:

```bash
__PRODUCT_CLI_NAME__ -p "..." --append-system-prompt "Focus on security issues"
__PRODUCT_CLI_NAME__ -p "..." --system-prompt "You are a release-notes writer."
__PRODUCT_CLI_NAME__ -p "..." --json-schema '{"type":"object","properties":{"ok":{"type":"boolean"}}}'
__PRODUCT_CLI_NAME__ --task-file task.md                 # append a task file to the system prompt
__PRODUCT_CLI_NAME__ -p "Refactor the auth module" --dry-run   # plan only (same as --permission-mode plan)
```

A prompt that starts with `/` runs that slash command or skill instead (`__PRODUCT_CLI_NAME__ -p "/audit src"`).
Print mode has no one to ask for permission, so a call that would ask is refused unless you pick a
permission mode that allows it (see [Permissions](#permissions)). To resume a session in print mode,
name it: `-r <id|name>`; `-c` continues the most recent one.

Exit codes:

| Code | Meaning                                                                                                                                                                                                                                             |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0    | Success, or you left a session, a served runtime or a question of a project, provider or web search setup with Ctrl+C, unless a start goes on from that question and finds no provider configured; never a `--goal` run whose goal is not satisfied |
| 1    | Any other failure that is reported: the command was refused, failed, or asked a question that was left without an answer                                                                                                                            |
| 2    | `--goal` ended or was interrupted without reaching its goal; a `secure` command repaired a swapped sealing key and finished                                                                                                                         |
| 3    | Provider configuration error at print-mode start (fix the settings, do not retry)                                                                                                                                                                   |
| 4    | A `secure` command found a swapped sealing key and could not repair it, or did not finish after the repair                                                                                                                                          |
| 5    | `secure enable`, `migrate` or `compact` ended incomplete, or `secure migrate --dry-run` found that a migration would: see in the output what is left, and run it again once that is dealt with                                                      |
| 130  | Ctrl+C during a print run, or a second Ctrl+C while the terminal UI shuts down                                                                                                                                                                      |

### Autonomous goals

`--goal` gives the agent an objective and lets it work turn after turn without further input until it
reports the goal done, reaches the iteration budget (`--goal-max-iterations`, default 25), or stops
making progress.

```bash
__PRODUCT_CLI_NAME__ --goal "add a health-check endpoint and a test, then stop"
__PRODUCT_CLI_NAME__ --goal "refactor the utils module" --goal-max-iterations 10
```

The agent's report alone ends a plain goal. To end it on evidence, name the commands that prove the
work with `--goal-check`:

```bash
__PRODUCT_CLI_NAME__ --goal "fix the date parser and add a regression test" \
  --goal-check "npm test" --goal-check "npm run lint" \
  --permission-mode acceptEdits --allowed-tools Bash
```

When the agent reports the goal done, `__PRODUCT_CLI_NAME__` itself runs the checks in the workspace, in the order
given, as the agent's own commands run and for at most 10 minutes each. The goal ends satisfied only
if every one exits 0 and the files did not change meanwhile. A check must end by itself, and it sees
the workspace as it is, ignored files included. A failure goes back to the agent, which keeps working
inside the same turn budget. The agent cannot skip a check, but it can edit the tests a
check runs, so still review the change.

Add `--goal-pr <base>` to publish the result. The run then starts from a clean checkout, and the agent
must commit all of its work on the branch that was checked out. `__PRODUCT_CLI_NAME__` pushes exactly the commit
that passed and opens a pull request into `<base>`, using your own `git` and `gh`. The pull request
states the commit, the model, the tool calls, the cost, each check with its result, and the known
limits. Start such a run in a clone whose git directory lies outside the clone, not in a linked worktree.
A linked worktree shares one repository directory with your other worktrees, so git commands in it
can reach their stashes, branches, configuration and worktree list. With the OS sandbox on, a
confined `git commit` needs the clone's git directory in `filesystem.allowWrite`. Put in your user
settings (`<user-state>/settings.json`) only this run's git directory, not a shared parent folder.
That setting applies to every session you start, so an agent can write each directory listed there.
Replace the entry before the next run, and remove it when you are done. A later settings file that
sets `sandbox.filesystem`, such as a trusted project's, replaces the whole object, `allowWrite` and
`denyRead` included.

Confined commands and goal checks share a private `"$TMPDIR"` until the session shuts down.
By default, Linux and WSL2 give each command its own `/tmp` mount, and macOS refuses writes
to shared temporary folders. Keep `filesystem.allowWrite` narrow. Granting a shared folder
makes other projects in it writable too. Paths in `filesystem.denyRead` stay hidden even
inside a write grant. See [OS sandbox](./permissions-and-hooks.md#os-sandbox).

A git command that runs outside the sandbox, from `excludedCommands` or with the sandbox off, can
read any file you can read, run any command through a git alias or `-c`, and change any repository
you can reach. The agent can also write this clone's git configuration, and git runs the programs
that configuration names, so do not run git in that clone outside the sandbox. Work with the pushed
branch in another clone.

The settings below confine the agent's commands. Set them before the run starts. With the sandbox
off, the example runs unconfined. Add this run's git directory, and only that one, to `allowWrite`
in `<user-state>/settings.json`:

```json
{
  "sandbox": {
    "enabled": true,
    "failIfUnavailable": true,
    "filesystem": { "allowWrite": ["~/goal-git/fix-date-parser.git"] }
  }
}
```

Write the issue text to `issue.md` in the folder you start from, outside the clone, then paste this
block there. It clones the repository with its git directory under `~/goal-git`, branches from
`origin/main`, runs the project's setup, trusts the clone and starts the run:

```bash
ISSUE="$PWD/issue.md"
mkdir -p "$HOME/goal-git"
git clone --separate-git-dir "$HOME/goal-git/fix-date-parser.git" <repository-url> fix-date-parser
cd fix-date-parser
git switch -c fix/date-parser origin/main
npm install
__PRODUCT_CLI_NAME__ trust --yes
__PRODUCT_CLI_NAME__ --goal "$(cat "$ISSUE")" --goal-check "npm test" --goal-pr main \
  --permission-mode acceptEdits --allowed-tools Bash --name date-parser
```

Granting trust needs a person at that terminal, even with `--yes`. The clone's `origin` is the
repository that the pull request goes to. Checks run as the agent's commands do. If the OS sandbox
is on and `network.enabled` is off, a check that needs a Unix socket or the network cannot pass there.

The agent's commands do not see your `GH_TOKEN` or `GITHUB_TOKEN` during such a run. Nothing is
merged: your review and CI decide that. To hand back a finding, resume the session with a new goal and
the same flags; the open pull request is updated.

A run that is interrupted or fails keeps its work, its session and its checks. Go on with it with
`__PRODUCT_CLI_NAME__ --resume <id|name> --goal-continue`. A goal that stopped at its turn budget or without
progress is over: resume the session with a new `--goal` and the same flags. If only the pull request step failed, the same command with
`--goal-pr <base>` repeats that step without asking the model again.

With `--output-format json` the one result line carries the whole goal under `data.goal`, including
the last verification, and the run's model, tool calls and cost under `data.run`.

In the terminal UI, `/goal <objective>` pursues a plain goal, with `/goal status` and `/goal cancel`.

### CI and scripts

For unattended runs, pick a permission mode that does not need a person, send the prompt on stdin,
and use JSON output. A fresh checkout is untrusted. Workspace trust requires confirmation at a
terminal, so an unattended job cannot grant it. Run with `--safe-mode`: project instruction files,
skills, plugins, hooks and MCP servers stay off and the folder stays Restricted.

```yaml
# .github/workflows/ai-review.yml
name: AI Code Review
on:
  pull_request:

jobs:
  review:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 2
      - uses: actions/setup-node@v4
        with:
          node-version: '22'
      - run: npm install -g @robota-sdk/agent-cli
      - name: AI diff review
        run: |
          { echo "Review this diff and list any issues:"; git diff HEAD~1; } | __PRODUCT_CLI_NAME__ -p \
            --safe-mode \
            --permission-mode plan \
            --no-session-persistence \
            --output-format json | jq -r '.result'
        env:
          ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}
```

| Option                                | Use                                                                    |
| ------------------------------------- | ---------------------------------------------------------------------- |
| `--permission-mode plan`              | Review only: the agent writes nothing and runs only read-only commands |
| `--permission-mode bypassPermissions` | Let the agent edit and run commands without asking                     |
| `--no-session-persistence`            | Leave no conversation on disk (session, history, transcripts)          |
| `--output-format json`                | One JSON result; check `.subtype` for `success` or `error`             |
| `--max-turns <n>`                     | Cap the number of agent turns                                          |

## Session management

Every conversation is a saved session you can come back to.

```bash
__PRODUCT_CLI_NAME__ -c                              # continue the most recent session in this folder
__PRODUCT_CLI_NAME__ -r <id-or-name>                 # resume a session
__PRODUCT_CLI_NAME__ -c --fork-session               # continue as a new session; the original is untouched
__PRODUCT_CLI_NAME__ -n "my-task"                    # name the new session
__PRODUCT_CLI_NAME__ --no-session-persistence        # leave nothing of this run on disk
```

`--no-session-persistence` keeps the conversation off disk. No session record, prompt-history entry or
subagent transcript is written, and the edit checkpoints that `/rewind` uses live in an owner-only
folder inside the state folder and are removed when the run ends. Durable memory is a separate setting:
if you turned it on, it still saves what it captures.

Inside the terminal UI: `/resume` opens the session picker, `/rename <name>` renames the session,
`/fork [name] [--same-dir]` copies the conversation into a background session and keeps you here, and
`/cd <directory>` continues the conversation as a new session in another folder.
In the background panel, attach to follow a running fork or continue it after it ends. The two
conversations stay separate. In a fork's detail view, `Ctrl+O` reads earlier output; sealed output
may require unlocking.

Sessions can also run without a terminal. `__PRODUCT_CLI_NAME__ session start --background` starts a supervised
session that keeps running after you close the terminal; `__PRODUCT_CLI_NAME__ session list`, `view`, `attach`,
`stop`, `rename`, `link-pr` and `unlink-pr` manage them. `__PRODUCT_CLI_NAME__ daemon start` keeps one long-lived
runtime per folder that the desktop app and `__PRODUCT_CLI_NAME__ --attach` connect to; `__PRODUCT_CLI_NAME__ --serve --open`
starts a runtime of its own and opens the GUI in a browser, which asks for an access code that the
command prints in its terminal. See
[Sessions, Background Sessions and the Daemon](./sessions-and-daemon.md) and
[The GUI and the Desktop App](./gui.md).

## Configuration

### Settings files

Settings are JSON files merged in this order, later files winning:

1. `<user-state>/settings.json` (user)
2. `~/.claude/settings.json` (user, Claude Code compatible)
3. `<project-state>/settings.json` (project)
4. `<project-state>/settings.local.json` (project, not committed)
5. `.claude/settings.json` (project, Claude Code compatible)
6. `.claude/settings.local.json` (project, not committed)

Project files load only in a trusted folder. Most command-line options apply to one run and win over
the settings files; where an environment variable is also involved, the order is given with the
option below. An organization can add a policy file at `<user-state>/org-policy.json` (for example
`allowedProviders`, `disableAutoMode`). `__PRODUCT_CLI_NAME__ --reset` deletes `<user-state>/settings.json` after
asking (`--yes` skips the question; it is required without a terminal).

### Providers and models

| Want to                                | Use                                                                                        |
| -------------------------------------- | ------------------------------------------------------------------------------------------ |
| Use another saved profile for one run  | `__PRODUCT_CLI_NAME__ --provider <profile>`                                                |
| Make a profile the default             | `__PRODUCT_CLI_NAME__ --provider <profile> --set-current`, or `/provider switch <profile>` |
| Use another model for one run          | `__PRODUCT_CLI_NAME__ --model <model>`                                                     |
| Fall back when the model is overloaded | `__PRODUCT_CLI_NAME__ --fallback-model a,b` (up to three; setting `fallbackModel`)         |
| Switch the model in a session          | `/model [<id>]`                                                                            |
| Manage profiles in a session           | `/provider current \| list \| switch <profile> \| add [type] \| edit \| reconnect \| test` |

`/provider switch` replaces the model in the running session and keeps the conversation. In the
terminal UI, `/provider list` lets you pick a profile and then switch, edit, test, duplicate or delete
it. `/model` without an id opens a picker of the models of all your profiles; `/model <id>` switches
the running session to that model and saves it on the profile, which becomes the default when the
model belongs to another profile. `--fallback-model` takes model names or `profile:model` entries and
moves a turn to the next one when the current model is overloaded, unavailable or failing.

### Model effort

`--effort` (or `/effort`) sets how hard the model thinks: `auto`, `none`, `minimal`, `low`, `medium`,
`high`, `xhigh` or `max`. The value comes from, in order: `--effort`, the `__PRODUCT_ENV_PREFIX__EFFORT` environment
variable, settings, the active preset, then the model's default. `auto` leaves the choice to the
provider. `max` lasts for the session only; `/effort <level>` can save a named level. `/effort` alone
reports the level in use and where it came from; print mode's JSON output carries the same record
under `data.effort`.

### Advisor

The advisor lets a cheaper main model ask a stronger model for a second opinion at the moments that
matter, instead of running the strong model for the whole session. With an advisor configured, the
main model gets an `Advisor` tool and is told to use it before committing to an approach, when the
same error keeps coming back, and before declaring the work done. You can also ask it to consult the
advisor.

```bash
__PRODUCT_CLI_NAME__ --advisor strong              # a provider profile
__PRODUCT_CLI_NAME__ --advisor strong:<model>      # a profile and a model
__PRODUCT_CLI_NAME__ --advisor off
```

`/advisor <profile>[:<model>]` changes it and saves it as `advisorModel` in `<user-state>/settings.json`;
the flag wins over the setting, and `__PRODUCT_ENV_PREFIX__DISABLE_ADVISOR=1` turns the advisor off entirely. Safe
mode ignores the saved advisor.

- **What it sees.** The whole conversation: the system prompt, your messages, the tool calls and
  their results. It answers with guidance, and the main model is told to check that guidance against
  its own evidence. The call shows in the transcript as `Advisor(<model>)`. If the conversation does
  not fit the advisor's context window, the oldest messages are left out (the system prompt is always
  kept); if it still does not fit, the advisor declines.
- **Limits.** At most two advisor calls per turn and a fixed number per session. The same question
  twice in one turn returns the earlier answer.
- **Prompt cache.** The `Advisor` tool is added only when a session starts with an advisor.
  `/advisor off` or `/advisor <model>` later changes where calls go, never the tool list, so the main
  model's cached prompt stays valid. An advisor set in a session that started without one takes effect
  in the next session.
- **Cost.** Advisor usage is saved with the session under the advisor's own model, so `/cost`,
  `__PRODUCT_CLI_NAME__ usage` and resumed sessions include it.
- **Privacy.** Sending the conversation to a destination the main model does not already use needs
  your consent once per destination (provider type and endpoint); the answer is remembered in
  `<user-state>/settings.json`. Print mode cannot ask, so such a call is declined until consent exists.
  The organization's `allowedProviders` policy applies to the advisor.
- **Subagents.** Subagents in the same process inherit the advisor; subagents in a child process do
  not.

### Helper provider

A session whose provider runs its own agent loop sends nothing else to that provider: the small
requests the host makes on the side, such as naming the session or classifying a permission in `auto`
mode, need a provider of their own. Name a provider profile for them in `<user-state>/settings.json`:

```json
{ "helperProvider": "fast" }
```

The profile must be one of your `providers`, and it is never guessed: without the setting those side
requests are not made (a session stays unnamed and `auto` mode is unavailable). Your organization's
`allowedProviders` policy applies, safe mode ignores the setting, and a name that cannot be built stops
the start with a message naming the setting. Sessions on an ordinary model provider do not use it.

A subagent does work in its own context; `/provider` replaces the main model; plan mode blocks changes
until you approve a plan. The advisor changes nothing and does no work: it reads the conversation and
gives the main model an opinion.

### Presets, output styles and language

- **Presets** bundle a work style (effort, autonomy, subagent use). `--preset <id>` or `/preset <id>`
  picks one; the default comes from the `preset` setting, else `default`. Built-in presets are
  `default`, `autonomous-builder`, `careful-reviewer` and `neutral-executor`; more can be added as
  files under `<user-state>/presets/`. `/preset` lists them.
- **Output styles** shape how answers are written: `--output-style <id>` or `/output-style <id>`
  with `default`, `concise`, `proactive`, `explanatory` or `learning`, plus your own styles from
  `<project-state>/output-styles/`. The choice is saved as `outputStyle`.
- **Language.** `--language <code>` or `/language <code>` (`ko`, `en`, `ja`, `zh`) sets the response
  language.

### Durable memory

Memory keeps facts worth reusing across sessions (preferences, project conventions, references). It
is off by default. `--memory` or `--no-memory` decides for one run and overrides the
`memory.enabled` setting; the `__PRODUCT_ENV_PREFIX__MEMORY=1|0` environment variable overrides both. Captured facts
wait in an approval queue unless you pass `--memory-autosave`. In a session, `/memory` lists, shows,
adds and reviews items (`/memory pending`, `/memory approve <id>`, `/memory reject <id>`). The model
can look memory up and add to it too, except in `plan` mode, where it saves nothing.

### Terminal appearance

| Setting             | How                                                                                                                                          |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Theme               | `/theme` lists and previews themes; `/theme <id>`; custom themes in `<user-state>/themes/`                                                   |
| Syntax highlighting | `/theme syntax on\|off`                                                                                                                      |
| Animation           | `--reduced-motion` / `--no-reduced-motion`, `__PRODUCT_ENV_PREFIX__REDUCED_MOTION=1\|0`, setting `reducedMotion`, or `/theme motion on\|off` |
| Status line         | `/statusline on \| off \| reset \| git on \| git off`                                                                                        |
| Keyboard shortcuts  | `/keybindings` opens `<user-state>/keybindings.json`; see [TUI Keybindings](./keybindings.md)                                                |
| Screen reader       | see below                                                                                                                                    |

For animation and screen-reader mode, the flag wins over the environment variable, which wins over
the setting.

**Screen reader mode.** The terminal UI draws boxes, repaints a live region and answers menus with
arrow keys, which a screen reader cannot follow. `--screen-reader` removes all three: no borders,
rules, banner or spinners; every message carries a role label (`you:`, `assistant:`, `tool:`); menus
are numbered lines answered by typing the number; markdown tables are flattened to `Header: value`;
word and line deletions are announced; and the terminal bell rings when a reply or a long tool
finishes. It is never turned on by detection.

| Channel                                       | Value                                                                   |
| --------------------------------------------- | ----------------------------------------------------------------------- |
| `--screen-reader`                             | on for this run                                                         |
| `--no-screen-reader`                          | off for this run                                                        |
| `__PRODUCT_ENV_PREFIX__SCREEN_READER=1`, `=0` | on / off for the environment; `INK_SCREEN_READER=true` also turns it on |
| `"screenReader": true`                        | on, in `<user-state>/settings.json`                                     |

The first line the UI prints names the mode and what set it, for example
`[Screen reader mode: on via flag]`. `__PRODUCT_ENV_PREFIX__SCREEN_READER_STARTUP_QUIET_MS` (default `900`) is how
long the CLI waits after that line before drawing the prompt; any key ends the wait and `0` skips it.

### Updates

`__PRODUCT_CLI_NAME__` checks npm for a newer `@robota-sdk/agent-cli` at startup (not in print mode) and prints the
`npm install -g '@robota-sdk/agent-cli@latest'` command when one exists. It never updates itself. The
check is cached in `update-check.json` in the cache folder (`cache/` inside `<user-state>` unless
`__PRODUCT_ENV_PREFIX__CACHE_DIR` names another); `--disable-update-check` skips it for one run and
`--check-update` checks now and exits.

### When something misbehaves

- `__PRODUCT_CLI_NAME__ doctor` (also `checkup`, `diagnose`) checks the configuration and runtime without starting
  a session, including how shell commands are contained. `__PRODUCT_CLI_NAME__ doctor --repair <check-id> [-y]`
  applies one allowlisted fix. In a session, `/doctor` runs the same checks.
- `__PRODUCT_CLI_NAME__ --safe-mode` starts with every customization off: project and user instruction files
  (`AGENTS.md`, `CLAUDE.md`), skills, custom commands, agent definitions, output styles, external
  presets, plugins, hooks from every settings layer, and MCP servers. Your provider, model, built-in
  tools, permission rules, themes and keybindings still apply, and nothing on disk changes. If the
  problem goes away, turn the customizations back on one at a time. Safe mode starts the folder
  Restricted whatever its trust decision, so it also works in print and serve mode.

## Permissions

Every tool call is checked against the permission mode and your allow, deny and ask rules.

| Mode                | Reads | File edits | Shell commands   |
| ------------------- | ----- | ---------- | ---------------- |
| `plan`              | yes   | refused    | refused          |
| `default`           | yes   | ask        | ask              |
| `acceptEdits`       | yes   | yes        | ask              |
| `bypassPermissions` | yes   | yes        | yes              |
| `auto`              | yes   | yes        | model classifier |

- Choose the mode with `--permission-mode <mode>` (`--dry-run` means `plan`), or in a session with
  `/mode <mode>` or `/permissions <mode>`.
- A subagent or a fork-context skill starts in the mode the session is in when it starts; one
  already running keeps its mode.
- `--allowed-tools a,b` adds tools that run without asking; `--denied-tools a,b` removes tools.
- `/permissions` shows the rules in force by settings file, the "allow always" approvals, and recent
  refusals with their reason. `/permissions retry <n>` lets one call the `auto` classifier blocked run
  when the agent tries it again.
- `/sandbox auto-allow | regular | off` controls the OS sandbox for shell commands.
- Built-in read-only commands (`ls`, `cat`, `grep`, `git status`, `git diff` and similar) run
  without asking in every mode, `plan` included.
- `ask` rules, removing a critical path, and writes into protected paths such as `.git`, `<project-state>`,
  `.claude` or `.agents` never run without asking, even under `bypassPermissions`.

The full rules, the `auto` classifier, the sandbox and hooks are in
[Permissions and Hooks](./permissions-and-hooks.md).

## Skills

A skill is a folder with a `SKILL.md` file that the agent loads when needed. `__PRODUCT_CLI_NAME__` discovers skills
in a trusted project and then in your home folder, checking these paths in each, first match per name
winning:

1. `<project-state>/skills/<name>/SKILL.md`
2. `.claude/skills/<name>/SKILL.md` (Claude Code compatible)
3. `.claude/commands/<name>.md` (Claude Code's older command format)
4. `.agents/skills/<name>/SKILL.md`

Each skill becomes a slash command: `/audit src/index.ts` runs the `audit` skill with arguments.
`/skills` lists them. Skills from plugins show their plugin (`/audit (my-plugin) ...`), and plugin
commands use `plugin:command` (`/my-plugin:audit`).

After a task goes well, ask for a short, reusable checklist. In a local interactive session, turn the
last answer into a personal slash command.

```text
Summarize how you reviewed this patch in three reusable steps. Omit project details.
/skill-save --last review-patch Review a patch
```

Read the preview and choose **Yes** to save, **No** to cancel or **Replace steps** to enter your own
instructions and review them again. The default is **No**. Only the latest completed text reply can
supply the steps. If it exceeds 1,200 characters or 16 lines, ask for a shorter answer. Check for
private details, secrets, shell expansions and placeholders before saving.

You can also supply the procedure directly on one line.

```text
/skill-save review-patch Review a patch | Read the diff, list risks and suggest a test.
```

The plain-text file at `<user-state>/skills/<name>/SKILL.md` holds the name, description and reviewed
steps. It is available across workspaces that use the same user state. Choose an unused name.
Use a one-line description of up to 256 characters. Saving never overwrites a skill.

Start a new session, check `/skills` and run `/review-patch`. A project skill with the same name
takes precedence. The model cannot save or invoke a personal skill created this way. Saving is
unavailable in safe mode, secure conversations, print mode and sessions started with
`--no-session-persistence`.

To review a saved procedure, run `/skill-manage` in the local interactive CLI and choose a name,
or run `/skill-manage review-patch` to open it directly. Read the steps and choose **Done** to
leave them unchanged. **Replace steps** asks for a new one-line procedure. **Disable** stops
the skill from running in new sessions. You can still inspect a disabled skill and **Enable** it
again. Confirm each change, then start a new session. Existing sessions keep the earlier catalog.

The manager recognizes personal procedures in the format saved by this version of the CLI or
its desktop host. It skips older, custom and project skills. If the file changes during review,
open it again. The model cannot manage these procedures.

The agent activates a skill through the `/skills` command tool (`__PRODUCT_MODEL_TOOL_PREFIX__skills` with
`args: "<skill-name> [args]"`), guided by the skill descriptions in its system prompt. Mentioning a
skill in text does not activate it.

| Frontmatter field          | Type    | Meaning                                                   |
| -------------------------- | ------- | --------------------------------------------------------- |
| `name`                     | string  | Command name (defaults to the folder or file name)        |
| `description`              | string  | One line shown in autocomplete and to the model           |
| `argument-hint`            | string  | Placeholder for the arguments, e.g. `<file>`              |
| `disable-model-invocation` | boolean | `true`: only a person can run it                          |
| `user-invocable`           | boolean | `false`: hidden from the `/` menu, only the model runs it |
| `allowed-tools`            | list    | Tools the skill may use                                   |
| `model`                    | string  | Model to run the skill with                               |
| `effort`                   | string  | Effort level to run the skill with                        |
| `context`                  | string  | `fork` runs the skill in a subagent                       |
| `agent`                    | string  | Agent definition for that subagent                        |

Before a skill runs, its body is expanded: `$ARGUMENTS` (all arguments), `$ARGUMENTS[N]` or `$N`
(one argument, from 0), `${CLAUDE_SESSION_ID}` (the session id), `${CLAUDE_SKILL_DIR}` (the absolute
folder the skill's file is in, so it can point at scripts it ships beside `SKILL.md`) and, for a
skill from a plugin, `${CLAUDE_PLUGIN_ROOT}` (the plugin's folder). A `` !`command` `` in the body
is replaced by that command's output, run in the project folder; the `CLAUDE_` variables are in its
environment, so `` !`bash "${CLAUDE_SKILL_DIR}/check.sh"` `` works. On Windows the command runs in
`cmd.exe`, which reads them as `%CLAUDE_SKILL_DIR%`.

Agent definitions for subagents are discovered in `<project-state>/agents/`, `.agents/agents/` and
`.claude/agents/`; the built-in ones are `general-purpose`, `Explore` and `Plan`.

## Plugins

A CLI plugin is a folder that adds skills, commands, agent definitions, hooks (`hooks/hooks.json`) and
MCP servers (`.mcp.json`) at once. Plugins come from marketplaces (a GitHub `owner/repo` or git URL)
and are installed under `<user-state>/plugins/` (user) or `<project-state>/plugins/` (project).

`/plugin` opens a menu to add marketplaces, browse and install plugins, and uninstall them. The same
actions as text:

```bash
/plugin list
/plugin install <name>@<marketplace>
/plugin uninstall <name>@<marketplace>
/plugin enable <name>@<marketplace>
/plugin disable <name>@<marketplace>
/plugin marketplace add <source>
/plugin marketplace remove <name>
/plugin marketplace update <name>
/plugin marketplace list
```

A session loads its plugins' skills, commands and hooks when it starts, so a plugin installed,
enabled or disabled takes effect in the next session or when you run `/reload-plugins`, which updates
the command list, executable skills and the model skill catalogue together. Hook changes take effect
in a new session.
Both you (`/<name>`) and the agent can run a plugin's skills and commands. These CLI plugins are
different from the SDK's runtime plugins for the `Robota` class; both are covered in
[Plugins](./plugins.md).

## Background work and automation

- **Subagents.** `/agent` starts and manages background subagent jobs: `/agent <prompt>`,
  `/agent <agent-name> <prompt>`, `list`, `parallel`, `status [group-id]`, `wait <group-id>`, `read <agent-id> [offset]`,
  `send <agent-id> <prompt>`, `stop <agent-id>`, `close <agent-id>`. The agent uses the same command
  to delegate work. Subagents get their own conversation and tools and inherit the session's hooks and
  permissions.
- **Split the work.** To draft a fix and write tests in separate Git worktrees, run
  `/agent parallel --detach --isolation worktree fix:"Fix the parser" tests:"Cover x=y"`.
  Use `LABEL=AGENT:"PROMPT"` to select an agent for a particular assignment. The command checks
  the whole batch before launching. If a worker fails to start, keep the IDs of the workers that
  did start. Repeating the whole command would run their assignments twice.
- **Compare independent attempts.** In a Git project, use
  `/agent parallel --compare Plan Explore -- Find the cause of the failing test`.
  Choose two or more agent names from `/agent list`. Repeat a name to get independent attempts.
  Each job gets the same prompt after `--` and starts in its own Git worktree at the committed
  revision. Uncommitted edits in the parent stay there. The jobs share the repository and inherit
  normal permissions. Each can incur model usage. A host without worktree support cannot run this
  comparison. Add `--detach` directly after `--compare` to keep working.
- **Review a group.** Use `/agent status` to find the group, then run the printed command, for
  example `/agent status group_1`. Jobs stay in launch order as results arrive. Check pending
  permissions, failures and any retained branch, path and change summary. Use `/agent read` with a
  live job ID for its log, or `/agent wait group_1` to collect the final summary. Inspect retained
  worktrees before merging any changes yourself.
- **Background tasks.** `/background list | read <task-id> [offset] | cancel <task-id> | close <task-id>`
  covers every background job, including a `/fork`.
- **Repeat a prompt.** `/loop 5m check the build` repeats on a fixed cadence; `/loop check the build`
  lets each iteration choose its next delay (1 to 60 minutes); bare `/loop` does bounded maintenance of
  the current work. `/loop list` and `/loop stop <id>` manage loops; Esc also stops a waiting
  self-paced loop when it is the only one. Loops expire after seven days, and a session has at most
  three. For a bare `/loop`, a trusted project's `<project-state>/loop.md` is used, else `<user-state>/loop.md`
  (at most 4096 bytes; it grants no permissions).
- **Wake later.** `/schedule in <N><s|m|h|d> <instruction>` or `/schedule cron "<expr>" <instruction>`
  wakes the agent later; `list`, `pause <id>`, `resume <id>` and `edit <id> <spec>` manage schedules.
  `/monitor "<command>" "<pattern>" <instruction>` wakes it when a line of the command's output
  matches. Prefer `/monitor` over polling with `/loop` when something can notify you.
- **Plans.** `/plan <objective>` drafts a plan and keeps the session read-only until you
  `/plan approve`; `/plan status` and `/plan revert` go with it.
- **Terminal helpers.** `/shell [command]` drops to an interactive shell and returns, `/editor [text]`
  composes a message in `$EDITOR`, and `/git status | diff [...] | commit [<subject>]` shows status and
  diffs or commits staged changes after confirming.

### Workflows (`/workflows`)

`/workflows` authors and runs DAG workflows saved as JSON files under `.workflows/`. It comes from the
`@robota-sdk/workflows` package, which the CLI pins at an exact version and bundles; that package is
released separately from the SDK packages.

```bash
/workflows create "<description>" [--input key=value] [--name <name>]  # design with the model, save, run
/workflows build "<description>" [--input key=value] [--name <name>]   # design and save, do not run
/workflows list                   # node kinds available (built-in and saved in this workspace)
/workflows catalog                # saved workflow files
/workflows validate <file.json>
/workflows run <file.json> [--detach]
/workflows status <run-id>        # a detached run
/workflows cancel <run-id>
```

`create` asks the active model to design a workflow from your description, saves it as
`.workflows/<name>.json` (prompt-backed nodes go under `.workflows/nodes/`), runs it, and reports the
saved path and outputs. Run `/workflows` commands yourself. `create` and `build` ask for interactive
confirmation before saving; without an interactive confirmation, the CLI cannot approve the write.

## Context, checkpoints and cost

- The status bar shows how full the model's context window is (warning color from 70%, error color
  from 90%). The session compacts automatically at about 83.5%. `/compact [instructions]` compacts
  now, for example `/compact focus on the API design decisions`.
- `/context` shows the context window and the files loaded as references; `/context add <path>`,
  `remove <path>` and `clear` manage references, and `/context auto` inspects or changes the
  auto-compact policy. See [Context Management](./context-management.md).
- `/rewind` lists edit checkpoints; `inspect`, `restore` (or `code`), `rollback`, `fork`, `switch` and
  `branches` work with them. Checkpoints need a trusted folder.
- `/cost` shows the session's token usage and cost, with how the cost was stated (billed or estimated)
  and how many calls could not be priced. A model with no known context window shows tokens without
  a maximum, and the CLI tells you once at startup; state the window in the profile as
  `options.models["<model>"].contextWindow`.

## Usage, logs and evals

`__PRODUCT_CLI_NAME__ usage` summarizes your local session history without calling a provider or printing prompts,
responses, paths or tool payloads: sessions, turns, tokens, cost (with how confident the estimate is),
daily totals and breakdowns by model and surface.

```bash
__PRODUCT_CLI_NAME__ usage                                   # last 7 days
__PRODUCT_CLI_NAME__ usage --period 30d --timezone Asia/Seoul
__PRODUCT_CLI_NAME__ usage --format json                     # versioned JSON (schemaVersion: 1)
__PRODUCT_CLI_NAME__ usage export --endpoint http://127.0.0.1:4318              # metrics to a local OTLP collector
__PRODUCT_CLI_NAME__ usage export --signal traces --endpoint http://127.0.0.1:4318
```

`usage export` sends content-free OTLP/HTTP JSON (`--signal metrics`, `traces` or `logs`) to a
loopback collector only. `__PRODUCT_CLI_NAME__ session analyze` reports timing for the latest session
(`--session <id>`, `--last <n>`, or `--usage` for tokens by agent and background task). The desktop app
shows the same usage report.

Each session keeps a JSONL event log (provider requests and responses, tool calls and results,
background task events) with its saved record: in the trusted project's `<project-state>/` folder on Linux,
under `<user-state>/` otherwise. Background subagents write their own transcripts next to it. `/validate-session` checks that the
current log is complete enough to replay.

`__PRODUCT_CLI_NAME__ eval <definition.mjs> [--threshold <0..1>]` runs an evals-as-code definition (cases, metrics
and a threshold) against the configured provider and exits `1` when the score falls below the
threshold, so it can gate CI.

## MCP servers and external events

MCP servers are defined under `mcpServers` in the settings files, and none is used until you approve
it. `/mcp` shows every server's approval and sign-in state; `/mcp approve|reject|revoke <server>`
decides trust, and `/mcp login <server>` signs in to an OAuth server from inside the session. Outside
a session, `__PRODUCT_CLI_NAME__ mcp login <name>` and `__PRODUCT_CLI_NAME__ mcp logout <name>` do the same. In the `__PRODUCT_CLI_NAME__`
executable, approvals persist in `<user-state>/mcp-approvals.json`; approving retries the connection in
this session, and `/mcp reload` retries later. OAuth servers also need sign-in; a stdio server needs
an authority that a host embedding the CLI supplies. A changed definition or trust generation needs
fresh approval. `__PRODUCT_CLI_NAME__ mcp add exa` (or `parallel`, both keyless web search servers) and
`__PRODUCT_CLI_NAME__ mcp add <name> <https-url>` add an HTTP server to your user settings and approve it in
one step; it connects at the next start.

A server can also advertise skills. `/mcp skill-list <server>` lists them, `/mcp skill-inspect <server>
<uri>` shows the exact instructions, and `/mcp skill-approve <server> <uri> <fingerprint>` and
`/mcp skill-withdraw <server> <uri>` grant or withdraw consent for that content, separately from the
server's trust.

`__PRODUCT_CLI_NAME__ mcp serve` turns `__PRODUCT_CLI_NAME__` into an MCP server for one session, over stdio, authenticated
loopback HTTP (`--http-token-file`, `--http-port`), or remote HTTP as an OAuth resource server
(`--http-public-url`, `--http-host`, `--oauth-issuer`, `--oauth-scopes`, `--oauth-allowed-subjects`,
`--trusted-proxy`). `--ask-client` puts the permission and ask prompts of a client's call to that
client through MCP elicitation instead of failing them; see the [MCP guide](./mcp.md).

`--external-event-grant <file>` lets a verified outside service send text events into a terminal
session (with `--external-event-port` and `--external-event-trusted-proxy`); `/events` lists and
revokes the grants.

Read stdout and stderr as you send requests to a stdio server. Both `mcp serve` and `acp` allow
one frame to take the unread output queue to 10 MiB or more. While that queue needs to drain,
another frame ends the connection with an error. The client should reconnect after fixing its reader.

When an error reaches the CLI entry point, it gives asynchronous stderr writes up to five seconds
to finish before exiting with code 1. This applies to ordinary commands too. A subagent worker
sets its exit code and lets its own work finish. These waits cannot interrupt a blocking OS write.
For `--serve`, keep reading diagnostics throughout the run. Its normal shutdown and a fatal
process crash do not use the stdio server's exit path.

See [Model Context Protocol (MCP)](./mcp.md).

## Editors (Agent Client Protocol)

`__PRODUCT_CLI_NAME__ acp` runs `__PRODUCT_CLI_NAME__` as an [Agent Client Protocol](https://agentclientprotocol.com/)
agent, so an editor that can launch an ACP agent (Zed, JetBrains, and other ACP clients) can use it
for the folder it opened. Configure the editor to run `__PRODUCT_CLI_NAME__ acp` with the project folder as
its working directory. The editor sends prompts, shows streamed replies, tool calls and the model's
reasoning when the provider streams it, asks you to
approve a tool call through its own dialog (which shows the whole command or the edit's diff, as the
terminal does), and can cancel a turn; a prompt that starts with `/` runs that command, and a skill
command streams its reply and asks for approval like a typed prompt.

The editor answers prompts and widens nothing. Permissions, the sandbox and workspace trust work as
in the terminal: in a folder that is not trusted yet the editor's new-session request is refused with
the instruction to run `__PRODUCT_CLI_NAME__ trust --yes`, then start the agent again. The session is
rooted in the folder the agent was started in; a different folder, MCP servers or extra roots sent by
the editor are refused, so configure MCP servers in the settings files. An ACP agent serves one
session per connection. The editor can reopen an earlier conversation of the same folder, which it
then shows again, unless the agent runs with `--no-session-persistence`; a conversation that is still
pursuing a goal, running a loop or holding a schedule that will fire opens only in the terminal, where
you can stop it. The editor can also offer the agent's slash commands and skills in its command list.
ACP v1 offers file operations by absolute pathname but cannot preserve a checked file's identity
across a filesystem rename. For containment, `Read`, `Write` and `Edit` therefore use the agent's
stable disk authority; they may not see unsaved editor buffers and their writes do not enter the
editor's undo history. Searches also read the files on disk, and commands never run in the editor's
terminal. Questions the agent would ask you are answered as cancelled, because ACP has no equivalent.

## Secure conversations

Secure conversations are optional and off until you enable them. While they are on, new session
records, prompt history, spilled tool output and edit checkpoints are sealed to a keyring that your
passphrase or its recovery key opens, and they are kept in a separate `secure-v1` area of the state
folders.

```bash
__PRODUCT_CLI_NAME__ secure setup              # create the keyring; the recovery key is shown once
__PRODUCT_CLI_NAME__ secure status             # the keyring file, its slots and its key fingerprint (no passphrase)
__PRODUCT_CLI_NAME__ secure enable             # verify the keyring, seal existing conversations, turn secure mode on
__PRODUCT_CLI_NAME__ secure disable            # new conversations are plaintext again; the sealed archive stays
__PRODUCT_CLI_NAME__ secure lock               # ask every live runtime to discard its keys
__PRODUCT_CLI_NAME__ secure verify [--recovery]             # unlock and check the stored sealing key
__PRODUCT_CLI_NAME__ secure change-passphrase [--recovery]  # set a new passphrase
```

On macOS, the terminal and the background runtime refuse every debugger attach while secure mode is on,
so another program of your account cannot read the open keys from their memory (Linux makes those
processes non-dumpable for the same reason). To debug one of them, start it with
`__PRODUCT_ENV_PREFIX__ALLOW_DEBUGGER_ATTACH=1`: that process can be attached to, and for that reason it
refuses to open the keys, saying so and naming the variable. It still writes sealed conversations, and
you unlock again by starting it without the variable. For a background runtime, set it where you start
the session or daemon.

A passphrase or recovery key is typed at an interactive terminal when asked. It is never an
argument and is never read from the environment, a pipe or a file, so the agent's shell tool cannot
run these commands for you. `secure enable` needs every session closed and refuses while plaintext
conversation data remains; `secure disable` asks for confirmation and needs every current-version
session to exit. In a secure terminal session `/unlock` asks for the passphrase and `/lock` discards the
keys again; both are yours alone, and the agent cannot run them. The terminal also locks by itself
after 15 minutes without a key typed at it. `secure lock` reaches live runtimes, not terminals: a
terminal's keys close with `/lock`, that idle lock, or when it exits.

Secure CLI conversations are available on macOS and Linux. On Windows `secure enable` refuses, and a
state that already has secure mode on refuses every command except `secure` (so `secure disable` is the
way back). The secure desktop window is available on macOS only.

Anything that a program running as your account could join does not start while secure mode is on:
`--serve --open`, `--serve --http-port`, `--serve --observer-port`, `mcp serve` over HTTP,
external-event grants, local peers, the device mesh, `/remote-control` and the terminal's own WebSocket
listener. The terminal UI, print mode, `mcp serve` over stdio and `acp` still work; print mode, `acp` and
`mcp serve` never ask for a passphrase and never open a sealed session, they only write, sealed.
`--help`, `--version`, `session list`, `doctor`, `init`, `--configure`, `--configure-provider` and
the other commands that read no saved conversation work without a passphrase too; `session list`
shows live and background sessions and says the saved ones are sealed, which the terminal opens with
`/unlock` and `/resume`. `usage`, `usage export` and `session analyze` report on saved
conversations, so while secure mode is on they say those are sealed and exit with status 1 without
reading anything; open a session in the terminal after `/unlock` instead. A
background session or daemon asks the person at the terminal to unlock when it starts, and is reached
through an owner link instead of a WebSocket token: `daemon start --json` prints no URL. See the
[agent-cli README](../../packages/agent-cli/README.md#create-a-keyring-for-secure-conversations).

## Devices and remote control

`/remote-control enable` pairs a browser with the running session over WebRTC.
Start tasks in the terminal. Use the paired browser to follow the session, answer questions,
and review permission requests.

`/devices` manages your device identity. `/peers` lists other live sessions and linked devices
and sends them messages or files. `/handoff` moves the conversation to another session or device.
All four commands are user-only. See [Devices, Peers and Remote Control](./devices-and-remote.md).

## Command reference

### Options

| Option                                                                                                                                                    | Meaning                                                                                                                                                                                                                                                                                                            |
| --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `-p`                                                                                                                                                      | Print mode: run the prompt argument (or stdin) and exit                                                                                                                                                                                                                                                            |
| `--output-format text\|json\|stream-json`                                                                                                                 | Print-mode output format (default `text`)                                                                                                                                                                                                                                                                          |
| `--bare`                                                                                                                                                  | Print mode: skip instruction files and plugins                                                                                                                                                                                                                                                                     |
| `--json-schema <schema>`                                                                                                                                  | Print mode: ask for JSON matching this schema                                                                                                                                                                                                                                                                      |
| `--system-prompt <text>`                                                                                                                                  | Replace the system prompt                                                                                                                                                                                                                                                                                          |
| `--append-system-prompt <text>`                                                                                                                           | Add to the system prompt                                                                                                                                                                                                                                                                                           |
| `--task-file <path>`                                                                                                                                      | Append a task file to the system prompt                                                                                                                                                                                                                                                                            |
| `--language <code>`                                                                                                                                       | Response language                                                                                                                                                                                                                                                                                                  |
| `--max-turns <n>`                                                                                                                                         | Stop after this many agent turns                                                                                                                                                                                                                                                                                   |
| `--goal <objective>`                                                                                                                                      | Pursue an objective autonomously, then exit                                                                                                                                                                                                                                                                        |
| `--goal-max-iterations <n>`                                                                                                                               | Turn budget for `--goal` (default 25)                                                                                                                                                                                                                                                                              |
| `--goal-check <command>`                                                                                                                                  | With `--goal`: a command that must exit 0 before the goal can end satisfied (repeatable)                                                                                                                                                                                                                           |
| `--goal-pr <base>`                                                                                                                                        | With `--goal-check` or `--goal-continue`: push the verified commit and open a pull request into `<base>`                                                                                                                                                                                                           |
| `--goal-continue`                                                                                                                                         | With `-c`/`-r`: go on with that session's unfinished goal                                                                                                                                                                                                                                                          |
| `-c`, `--continue`                                                                                                                                        | Continue the most recent session                                                                                                                                                                                                                                                                                   |
| `-r`, `--resume <id\|name>`                                                                                                                               | Resume a session                                                                                                                                                                                                                                                                                                   |
| `-n`, `--name <name>`                                                                                                                                     | Name the new session                                                                                                                                                                                                                                                                                               |
| `--fork-session`                                                                                                                                          | With `-c`/`-r`: continue as a new session, leaving the original untouched                                                                                                                                                                                                                                          |
| `--no-session-persistence`                                                                                                                                | Leave no conversation on disk: no session, prompt history or subagent transcript; `/rewind` works only until the run ends                                                                                                                                                                                          |
| `--permission-mode <mode>`                                                                                                                                | `plan`, `default`, `acceptEdits`, `bypassPermissions` or `auto`                                                                                                                                                                                                                                                    |
| `--dry-run`                                                                                                                                               | Same as `--permission-mode plan`                                                                                                                                                                                                                                                                                   |
| `--allowed-tools <list>`                                                                                                                                  | Tools that run without asking (comma-separated)                                                                                                                                                                                                                                                                    |
| `--denied-tools <list>`                                                                                                                                   | Tools to remove (comma-separated)                                                                                                                                                                                                                                                                                  |
| `--safe-mode`                                                                                                                                             | Start with every customization off                                                                                                                                                                                                                                                                                 |
| `--restricted-workspace`                                                                                                                                  | With print mode, `--goal`, `--serve`, `daemon start` or `session start`: start without the project's settings, hooks, plugins, skills and MCP servers                                                                                                                                                              |
| `--provider <profile>`                                                                                                                                    | Use this provider profile for the run                                                                                                                                                                                                                                                                              |
| `--set-current`                                                                                                                                           | With `--provider` or `--configure-provider`: save it as the default                                                                                                                                                                                                                                                |
| `--model <model>`                                                                                                                                         | Model for this run                                                                                                                                                                                                                                                                                                 |
| `--fallback-model <list>`                                                                                                                                 | Models to move a turn to when the model is overloaded                                                                                                                                                                                                                                                              |
| `--effort <level>`                                                                                                                                        | Model effort                                                                                                                                                                                                                                                                                                       |
| `--advisor <profile[:model]>\|off`                                                                                                                        | Model the main model may consult                                                                                                                                                                                                                                                                                   |
| `--preset <id>`                                                                                                                                           | Preset to apply                                                                                                                                                                                                                                                                                                    |
| `--output-style <id>`                                                                                                                                     | Response style                                                                                                                                                                                                                                                                                                     |
| `--memory`, `--no-memory`                                                                                                                                 | Turn durable memory on or off for this run                                                                                                                                                                                                                                                                         |
| `--memory-autosave`                                                                                                                                       | Save captured memory without the approval queue                                                                                                                                                                                                                                                                    |
| `--screen-reader`, `--no-screen-reader`                                                                                                                   | Plain-text screen-reader mode on or off                                                                                                                                                                                                                                                                            |
| `--reduced-motion`, `--no-reduced-motion`                                                                                                                 | Animation off or on                                                                                                                                                                                                                                                                                                |
| `--configure`                                                                                                                                             | Interactive provider setup                                                                                                                                                                                                                                                                                         |
| `--configure-provider <profile>`                                                                                                                          | Save a provider profile from flags                                                                                                                                                                                                                                                                                 |
| `--type`, `--model`, `--base-url`, `--api-key`, `--api-key-env`                                                                                           | Profile fields for `--configure-provider`                                                                                                                                                                                                                                                                          |
| `--settings-scope user\|project-local`                                                                                                                    | Which settings file provider setup writes                                                                                                                                                                                                                                                                          |
| `--session-log <path>`                                                                                                                                    | Replay a recorded session log instead of calling a model                                                                                                                                                                                                                                                           |
| `--serve`                                                                                                                                                 | Run the headless runtime over a loopback WebSocket; with `--http-port <port>` also serve the agent HTTP API on loopback (bearer of at least 32 characters in `__PRODUCT_ENV_PREFIX__HTTP_TOKEN`), or with the remote flags as an OAuth resource server. Port `0` takes a free port; stderr names the bound address |
| `--open`                                                                                                                                                  | With `--serve`: also serve the GUI on localhost and open it in a browser, which asks for the access code printed in the terminal (needs an interactive terminal)                                                                                                                                                   |
| `--observer-port <port>`                                                                                                                                  | With `--serve`: also open a read-only observer listener on loopback, admitted by its own token of at least 32 characters in `__PRODUCT_ENV_PREFIX__OBSERVER_TOKEN`. Port `0` takes a free port; stderr names the bound address                                                                                     |
| `--attach [--screen-reader\|--no-screen-reader]`                                                                                                          | Open the terminal UI on this folder's running daemon                                                                                                                                                                                                                                                               |
| `--external-event-grant <file>`                                                                                                                           | Admit verified external events into this terminal session (repeatable)                                                                                                                                                                                                                                             |
| `--external-event-port <port>`                                                                                                                            | Loopback port for external events                                                                                                                                                                                                                                                                                  |
| `--external-event-trusted-proxy <ip>`                                                                                                                     | Proxy whose `X-Forwarded-For` is believed (repeatable)                                                                                                                                                                                                                                                             |
| `--http-token-file`, `--http-port`, `--http-host`, `--http-public-url`, `--oauth-issuer`, `--oauth-scopes`, `--oauth-allowed-subjects`, `--trusted-proxy` | Transport options for `__PRODUCT_CLI_NAME__ mcp serve`; all but `--http-token-file` also with `--serve --http-port`                                                                                                                                                                                                |
| `--ask-client`                                                                                                                                            | With `__PRODUCT_CLI_NAME__ mcp serve`, ask the calling MCP client to answer permission and ask prompts (allow once or deny)                                                                                                                                                                                        |
| `--reset`                                                                                                                                                 | Delete `<user-state>/settings.json` after confirming                                                                                                                                                                                                                                                               |
| `-y`, `--yes`                                                                                                                                             | Skip confirmations (required for `--reset` without a terminal)                                                                                                                                                                                                                                                     |
| `--check-update`                                                                                                                                          | Check npm for a newer version and exit                                                                                                                                                                                                                                                                             |
| `--disable-update-check`                                                                                                                                  | Skip the startup update check                                                                                                                                                                                                                                                                                      |
| `--version`                                                                                                                                               | Print the version                                                                                                                                                                                                                                                                                                  |
| `-h`, `--help`                                                                                                                                            | Print help                                                                                                                                                                                                                                                                                                         |

### Subcommands

| Command                                                                                                          | Meaning                                                                                                                                        |
| ---------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `__PRODUCT_CLI_NAME__ init`                                                                                      | Write `AGENTS.md` and `<project-state>/settings.json`                                                                                          |
| `__PRODUCT_CLI_NAME__ trust [status\|grant\|revoke] [--yes]`                                                     | Show or change this folder's trust decision                                                                                                    |
| `__PRODUCT_CLI_NAME__ doctor [--repair <check-id>] [-y]`                                                         | Diagnose configuration and runtime readiness (aliases `checkup`, `diagnose`)                                                                   |
| `__PRODUCT_CLI_NAME__ open '<__PRODUCT_PROTOCOL_SCHEME__://open?v=1&prompt=...&cwd=...>'`                        | Start a session in a trusted folder with the prompt filled in, unsent                                                                          |
| `__PRODUCT_CLI_NAME__ usage [--period 7d\|30d] [--timezone <IANA>] [--format text\|json]`                        | Personal usage report                                                                                                                          |
| `__PRODUCT_CLI_NAME__ usage export [--signal metrics\|traces\|logs] --endpoint <url>`                            | Export content-free usage to a loopback OTLP collector                                                                                         |
| `__PRODUCT_CLI_NAME__ session list [--format text\|json]`                                                        | Live processes, saved sessions and supervised sessions                                                                                         |
| `__PRODUCT_CLI_NAME__ session view [--cwd <dir>] [--name <text>] [--pr <n>] [--state <state>]`                   | Browse live supervised sessions (terminal only)                                                                                                |
| `__PRODUCT_CLI_NAME__ session start --background [--name <name>] [--restricted-workspace] [event-grant options]` | Start a supervised session that outlives the terminal; `--restricted-workspace` starts it Restricted in a folder not trusted yet               |
| `__PRODUCT_CLI_NAME__ session attach <id> [--observe]`                                                           | Drive or watch a supervised session                                                                                                            |
| `__PRODUCT_CLI_NAME__ session stop <id>`                                                                         | Stop a supervised session                                                                                                                      |
| `__PRODUCT_CLI_NAME__ session rename <id> <name>`                                                                | Rename a supervised session                                                                                                                    |
| `__PRODUCT_CLI_NAME__ session link-pr <id> <https-pr-url>` / `unlink-pr <id>`                                    | Set or clear a supervised session's PR link                                                                                                    |
| `__PRODUCT_CLI_NAME__ session events list <id> [--json]` / `events revoke <id> <grant-id>`                       | External-event grants of a supervised session                                                                                                  |
| `__PRODUCT_CLI_NAME__ session release <session-id> [--force]`                                                    | Remove a saved session's writer marker nobody holds; `--force` also removes one another machine may hold, after asking at your terminal        |
| `__PRODUCT_CLI_NAME__ session analyze [--session <id>\|--last <n>\|--usage]`                                     | Timing and token analysis of saved sessions                                                                                                    |
| `__PRODUCT_CLI_NAME__ daemon start [--json] [--restricted-workspace]`                                            | Start or reuse this folder's daemon; `--json` prints its id and URL; `--restricted-workspace` starts it Restricted in a folder not trusted yet |
| `__PRODUCT_CLI_NAME__ daemon status [--json]` / `stop` / `clear-start-lock`                                      | Check, stop, or remove a start lock left by a `daemon start` that is gone                                                                      |
| `__PRODUCT_CLI_NAME__ mcp serve [options]`                                                                       | Serve one session as an MCP server                                                                                                             |
| `__PRODUCT_CLI_NAME__ mcp add <exa\|parallel>` / `mcp add <name> <https-url>`                                    | Add an HTTP MCP server to your user settings, approved; it connects at the next start                                                          |
| `__PRODUCT_CLI_NAME__ mcp login <name> [--client-secret] [--no-browser]`                                         | Sign in to an OAuth MCP server                                                                                                                 |
| `__PRODUCT_CLI_NAME__ mcp logout <name>`                                                                         | Sign out and revoke its tokens                                                                                                                 |
| `__PRODUCT_CLI_NAME__ acp`                                                                                       | Run as an Agent Client Protocol agent for an editor, over stdio                                                                                |
| `__PRODUCT_CLI_NAME__ eval <definition> [--threshold <0..1>]`                                                    | Run an eval definition; exit 1 below the threshold                                                                                             |
| `__PRODUCT_CLI_NAME__ secure setup \| status \| enable \| disable \| lock`                                       | Secure conversations: keyring and mode; see [Secure conversations](#secure-conversations)                                                      |
| `__PRODUCT_CLI_NAME__ secure verify [--recovery]` / `change-passphrase [--recovery]`                             | Check the stored sealing key, or set a new passphrase                                                                                          |
| `__PRODUCT_CLI_NAME__ user-local storage list \| memory ...`                                                     | The `/user-local` command outside a session                                                                                                    |

### Slash commands

Type `/` for the command menu: arrow keys move, Tab inserts the command without running it, Enter
runs it. Skills and plugin commands appear below the built-in commands. `/help` lists everything
available in the current session.

| Command                                                                    | What it does                                                          |
| -------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| **Session**                                                                |                                                                       |
| `/help`                                                                    | List available commands                                               |
| `/clear`                                                                   | Clear the conversation                                                |
| `/resume`                                                                  | Pick a previous session to resume                                     |
| `/rename <name>`                                                           | Rename the session                                                    |
| `/fork [name] [--same-dir]`                                                | Copy the conversation into a background session and keep working here |
| `/cd <directory>`                                                          | Continue as a new session in another folder                           |
| `/cost`                                                                    | Token usage and cost                                                  |
| `/validate-session`                                                        | Check the session log is replay-complete                              |
| `/exit`                                                                    | Exit                                                                  |
| **Model**                                                                  |                                                                       |
| `/provider [current\|list\|switch\|add\|edit\|reconnect\|test]`            | Manage provider profiles                                              |
| `/model [<id>]`                                                            | Pick or switch the model across your profiles                         |
| `/effort [level]`                                                          | Show or change model effort                                           |
| `/advisor [<profile>[:<model>]\|off]`                                      | Show, set or turn off the advisor                                     |
| `/preset [list\|<id>]`                                                     | List or switch presets                                                |
| `/output-style [list\|<id>]`                                               | List or switch response styles                                        |
| `/language <code>`                                                         | Set the response language                                             |
| **Permissions**                                                            |                                                                       |
| `/permissions [mode\|retry <n>\|remove <scope> <kind> <rule>]`             | Rules, recent refusals, change mode, or delete a rule                 |
| `/mode [mode]`                                                             | Show or change the permission mode                                    |
| `/sandbox [auto-allow\|regular\|off]`                                      | How shell commands are confined                                       |
| `/unlock`, `/lock`                                                         | Open or drop the keys of secure conversations (secure sessions only)  |
| **Context and memory**                                                     |                                                                       |
| `/compact [instructions]`                                                  | Compact the context now                                               |
| `/context [list\|add\|remove\|clear\|auto]`                                | Context window, references, auto-compact policy                       |
| `/memory [list\|show\|add\|pending\|approve\|reject\|used]`                | Durable project memory                                                |
| `/user-local [storage\|memory]`                                            | Inspect user-local storage and memory                                 |
| `/rewind [list\|inspect\|restore\|code\|rollback\|fork\|switch\|branches]` | Edit checkpoints                                                      |
| **Work**                                                                   |                                                                       |
| `/skill-save --last <name> <description>`                                  | Review the last reply and save it as a personal skill                 |
| `/skill-save <name> <description> \| <steps>`                              | Review and save a personal skill for future sessions                  |
| `/skill-manage [name]`                                                     | Inspect, replace, disable or re-enable a personal skill               |
| `/skills [list\|<skill> [args]]`                                           | List or run skills                                                    |
| `/agent ...`                                                               | Background subagent jobs                                              |
| `/background [list\|read\|cancel\|close]`                                  | Background tasks                                                      |
| `/goal <objective>\|status\|cancel`                                        | Autonomous goal                                                       |
| `/plan <objective>\|status\|approve\|revert`                               | Plan, review, approve, act                                            |
| `/loop ...`                                                                | Repeat a prompt                                                       |
| `/schedule ...`                                                            | Wake the agent on a timer                                             |
| `/monitor "<command>" "<pattern>" <instruction>`                           | Wake the agent on matching output                                     |
| `/workflows ...`                                                           | Author and run DAG workflows                                          |
| `/shell [command]`                                                         | Interactive shell, then return (terminal only)                        |
| `/editor [text]`                                                           | Compose a message in `$EDITOR` (terminal only)                        |
| `/git status\|diff\|commit`                                                | Git status, diffs, commit staged changes                              |
| **Extensions and connections**                                             |                                                                       |
| `/plugin ...`                                                              | Manage plugins and marketplaces                                       |
| `/reload-plugins`                                                          | Reload plugin resources                                               |
| `/mcp [status\|approve\|reject\|revoke\|login\|logout\|reload\|skill-*]`   | MCP server trust, sign-in and skills                                  |
| `/events [revoke <grant-id>]`                                              | External-event grants                                                 |
| `/settings`                                                                | Enable or disable transports and set their options                    |
| `/remote-control [enable\|stop\|status\|devices\|revoke]`                  | Pair a browser to follow this session and answer requests             |
| `/devices [list\|init\|add\|join\|revoke\|recover]`                        | This device's identity among your devices                             |
| `/peers [send\|send-file]`                                                 | Other live sessions and linked devices                                |
| `/handoff [session-id]`                                                    | Move this conversation to another session or device                   |
| **Setup and appearance**                                                   |                                                                       |
| `/doctor [repair <check-id>]`                                              | Diagnose configuration                                                |
| `/theme [list\|<id>\|syntax on\|off\|motion on\|off]`                      | Terminal theme (terminal only)                                        |
| `/keybindings`                                                             | Edit keyboard shortcuts (terminal only)                               |
| `/statusline [on\|off\|reset\|git on\|git off]`                            | Status line fields                                                    |
| `/reset`                                                                   | Delete settings and exit                                              |

The agent can run some commands itself through a command tool: `/skills`, `/agent`, `/compact`,
`/context` (reading), `/cost` (the report), `/memory` (except `approve` and `reject`), `/mcp status` and
`/mcp skill-list`, `/schedule`, `/monitor`, and `/loop`. Every other command, and every
trust, credential or pairing action, runs only when you type it.

## The terminal UI

- **Input.** Up and Down move between the rows of a long prompt; Ctrl+R searches prompt history (a
  secure attached terminal has no history search).
  Pasted multi-line text collapses to a label such as `[Pasted text #1 +42 lines]` and is expanded
  when you send it.
- **Queue.** A prompt sent while the agent is working waits in a queue (the input border changes
  color) and is sent when the turn ends; Backspace cancels it.
- **Interrupt.** Esc stops the current response; the partial answer is kept and marked interrupted.
  Ctrl+C exits after saving the session; a second Ctrl+C during that shutdown quits at once.
- **Permission prompts.** A call that needs approval shows a prompt with allow once, allow for the
  session, allow for the project, and deny. A key pressed just as the prompt appears does not answer
  it.
- **Transcript.** Tool calls show their status with a symbol and a color; edits show as diffs; long
  command output is collapsed; background jobs show as a tree.
- **Session name.** A named session shows its name in the input border, the terminal title and the
  status bar.

Known limitation: Korean and other CJK input methods can crash macOS Terminal.app because of how the
terminal handles raw-mode input. Use another terminal such as [iTerm2](https://iterm2.com/).

The CLI keeps no session logic of its own: `InteractiveSession` in `@robota-sdk/agent-framework` owns
the session, and the terminal UI renders its events. See the
[agent-cli SPEC](../../packages/agent-cli/docs/SPEC.md) for the CLI's contract and the
[agent-framework SPEC](../../packages/agent-framework/docs/SPEC.md) for the session it drives.
