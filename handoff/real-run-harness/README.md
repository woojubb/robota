# Real-run harness (handoff copy, not for merge)

These scripts drove the real-run checks behind the `feat/native-runtime-sdk`, `feat/native-runtime-cli`
and `fix/model-cost-accuracy` branches. They lived outside the repository; this branch carries a copy so
another machine can rerun the same checks. Moving the reusable pieces into the repository properly is
the in-repository harness issue; this branch is its starting material and is never merged.

Every script runs the SOURCE CLI (`packages/agent-cli/src/bin.ts` through tsx) with a disposable HOME,
product state directory, TMPDIR and workspace, scrubs the credential from everything it captures, and
checks afterwards that the credential appears in no file or terminal output.

## Common environment

| Variable | Meaning |
|---|---|
| `ROBOTA_REPO` | Absolute path of the checkout to run (dependencies installed). |
| `SDK_HOOK_PACKAGES` | SDK packages redirected to workspace source through `workspace-sdk-hook.mjs` (agent-cli pins published SDK versions, so an unreleased SDK change is invisible without it). `none` disables the hook. |
| `KEEP_SCRATCH=1` | Keep the disposable directories for inspection. |
| `RESULT_NAME` | Pricing scripts: base name of the result files (default `result`). |

Hook package lists that were needed:

- native runtime runs: `agent-framework,agent-ui-terminal,agent-core,agent-session` (add `agent-provider` to see the Claude model metadata)
- pricing runs: `agent-framework,agent-ui-terminal,agent-core,agent-session,agent-provider,agent-session-analytics` (the published analytics package imports an export the workspace core no longer has, so it must be redirected too)

## native-runtime/ (subscription runtime provider, macOS only)

Needs `NATIVE_ROOT` (the native runtime install root) and the subscription token in a file
(`NATIVE_TOKEN_FILE`, default `~/.config/robota-native/token`). The `*-real.sh` launchers read the
token into the child environment only; never print it.

- `tui-run-real.sh` → `tui-run.mjs`: two TUI turns in one conversation on one native process.
- `scenarios-real.sh` → `tui-scenarios.mjs`: daily-use scenarios (`SCENARIOS=approval,approvalMore,acceptEdits,print,cancel,cancelTool,resume`). Pitfalls: markers count only after `Robota:`; failure is the `✖` glyph; `/clear` needs Enter on its confirmation; a fast model can finish before a late Esc, so use `CANCEL_AFTER_MS` (default 5000).
- `run-real.sh` / `run.sh` → `run.mjs`: `--serve` acceptance over the WebSocket transport (`MODE=real|simulated`; simulated uses `simulated-api.mjs` and needs no token).
- `probes/interrupt-probe.qualify.ts` and `cancel-continuation-design.md`: the probe and the design notes behind "a cleanly cancelled turn keeps the conversation".
- `workspace-product-hook.mjs`: older hook for agent-product only (kept because `run.mjs` can use it).

## pricing/ (cost checks through a model gateway)

Needs `CREDENTIAL_ENV_FILE`: a file with an `AI_GATEWAY_API_KEY=` line; only that line is read.

- `run-cache.sh` → `tui-cache-cost.mjs`: TUI on the Anthropic provider configured like the vendor endpoint (no `baseURL` in settings, so the adapter sends prompt-cache markers); the SDK's own `ANTHROPIC_BASE_URL` sends requests to a local recording proxy in front of the gateway. Two turns then `/cost`; compares the displayed cost, the persisted turn costs, the gateway's billed cost per request, the expected cost at list price with cache rates, and the old uncached figure. Last result: persisted turn costs equal the billed cost of those calls to the last digit; the title-generation call is not tracked.
- `run.sh` → `tui-cost.mjs`: the same through a configured `baseURL` (the adapter then sends no cache markers).
- `run-probe.sh` → `cache-probe.mjs`: two direct gateway calls with a cache marker, to check the gateway passes markers and bills cache writes and reads.

## source-config/

Vitest configs that run `agent-provider-native-runtime`'s unit tests and loopback qualification
against agent-core / agent-session SOURCE instead of the published versions it pins:

```bash
ROBOTA_REPO=$PWD npx vitest run --config <path>/source-config/vitest.source.config.ts
```
