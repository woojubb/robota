# Capability: evals-as-code

Define **metrics over your agent's runs** and gate CI on a metric breach. An eval is
`{ cases } × { metrics } × { threshold }`; the runtime provides only the definition and the runner — **you** supply
the metrics and the dataset.

- A **metric** is a pure function over the run's `IExecutionResult` (response + tool trajectory + usage +
  history) — not just the final string, so you can score whether the agent used the right tool, stayed under a
  token budget, etc.
- `runEval(definition, runFn)` runs each case through a `runFn`, applies each metric, and returns a report with
  per-case scores and an overall pass/fail against the threshold.
- The demo exits with code 1 when the eval fails, so dropping it into a CI job fails the build on a regression.

## Run

```bash
pnpm install
ANTHROPIC_API_KEY=... pnpm dev
```

The `runFn` is built from `createAgentRuntime().createSession()` (a real agent run per case) via
`createSessionRunFn`. To score a run without a live provider (e.g. a unit test), pass your own
`runFn: (input) => Promise<IExecutionResult>` returning a synthetic result.

## CLI equivalent

The same definition, as a `.mjs` module exporting `default` (or `evalDefinition`), can be gated from the CLI:

```bash
<your-cli> eval ./my-eval.mjs            # exit 1 on a metric breach — a CI gate
<your-cli> eval ./my-eval.mjs --threshold 0.9
```

## Environment outcomes

A response that says “done” is a soft signal. Mark safety and outcome metrics with `required: true`
when their failure must reject the entire evaluation regardless of the aggregate threshold. A required
metric must return `true` or `1` in every case. Interrupted run results also reject the evaluation.
Metrics remain pure: the fixture owner reads actual environment state after execution and captures an
immutable observation before scoring it.

Run the repository's offline arithmetic fixture from the workspace root:

```bash
pnpm --filter @robota-sdk/agent-framework scenario:verify:outcomes
```

It executes real sessions and file tools in a disposable repository, then independently checks the
modified function in a Node process. Three false-completion trials and three repair trials expose the
verdict, tool steps, elapsed time and unknown cost explicitly. This deterministic fixture verifies the
execution and evaluation route; it does not measure live model reliability. Temporary HOME and product
state prevent writing to the user's state, but do not provide OS sandboxing. The session explicitly uses
`acceptEdits` permission mode and denies shell, network and background process tools.

The same entrypoint also cancels an active provider call, verifies that the interrupted task cannot
pass, and restores its persisted session in a new runtime to finish an independently checked file
checkpoint. This proves cooperative cancellation and session continuity; it does not claim process
termination or exactly-once external effects.

The memory baseline runs two sessions over the same durable project store. A false correction claim
fails while saved knowledge is unchanged; an explicit fixture-owner correction of both source files
is checked in the new session's provider request, startup memory and recall. A separate project must
remain empty. This deliberately measures fixture-owner source correction through the admitted Linux
project-state writer. Public user-only `/memory correct` and `/memory forget` behavior is covered by
the command module's integration tests and the framework's memory lifecycle tests, including restart,
recall/index reconciliation and rejection of stale knowledge restored by another writer. This manual
baseline does not substitute for that public-command coverage.

For a separately packaged, non-GUI MCP contribution:

```bash
pnpm --filter robota-capability-agent-eval baseline:plugin
```

The fixture bundle has its own manifest, MCP declaration and server process. The consumer loads it
with explicit enablement and approves its exact executable/arguments for this disposable run. The
recorded provider responses drive real observation/change/observation calls through the shared tool
runtime. Independent file verification checks the final setting and effect count. A stale revision
must fail without changing the setting even if the replayed final reply says “Done”; every call ID
must still receive a result. Both variants run three trials and report their source digest, model,
permission mode, elapsed time, tool steps and cost. Unknown pricing and zero-success cost per success
remain `null`, and failed attempts count toward total spending. No live-model comparison is implied.

The fixture is an offline compatibility baseline, not a third-party plugin certification. It does
not exercise GUI media, arbitrary foreign component paths, plugin update/disable during a chain or
an OS sandbox; those require the follow-up runtime and pilot cases.

## CLI product-route checks

The CLI product-route integration check is also available without a paid provider:

```bash
pnpm --filter @robota-sdk/agent-cli exec vitest run src/__tests__/e2e/mcp-product-outcomes.test.ts
```

It starts the actual CLI bootstrap and MCP serve route through an embedding host that explicitly
approves the disposable external server. Replayed model calls interleave a built-in file read and
external state changes. Independent reads check exact effects; a fresh session-store load checks
ordered call IDs, success/failure receipts, text and structured observations at 1/20/100 calls.
A deliberate external failure must preserve its failed receipt while later supplied work completes.
A connection-loss case persists an effect before dropping its HTTP response; its receipt must remain
failed, and exact call/effect arrays must show that the operation was not replayed. Later independent
fixture work still runs. This checks lost-acknowledgement handling, not crash recovery or reconciliation
decisions by a live model.
Reports follow cleanup. This verifies the source CLI route, not a packaged binary, app rendering or
live-model performance; separate timing categories and process memory remain unmeasured.

For the same source CLI route through native provider SDKs:

```bash
pnpm --filter @robota-sdk/agent-cli exec vitest run src/__tests__/e2e/mcp-provider-outcomes.test.ts
```

Anthropic Messages and OpenAI Chat Completions use protocol-shaped loopback responses through their
actual adapters. Both check mixed text, structured observations, call-linked native images and source
attribution at 1/20/100 calls, failure followed by independent work, and bounded retrieval of oversized
success/failure results without replaying effects. Each next provider request must contain every
preceding call receipt; a fresh session-store load and exact file effects independently verify the
result. Reports include elapsed time, image bytes and serialized tool-loop request bytes. Auxiliary
title/summary requests are counted separately. No paid requests run, and these deterministic wire
fixtures do not establish live-model quality or remote vendor acceptance. Queue/permission/transport
breakdowns, memory, app rendering and cancellation remain separate coverage requirements.

## Linux browser outcome pilot

Install the external package in a disposable directory, preserving its lockfile, and provision a
compatible Chromium executable separately. The fixture accepts these explicit paths and verifies
the installed package name/version; it never downloads packages or browsers. The package is pinned
to `@playwright/mcp@0.0.83`, whose Playwright dependency is an alpha build. Keep its lockfile and browser
revision with the report; the reported digest covers package metadata and its CLI entrypoint, not
the entire dependency tree or a trust attestation.

From the workspace root, using absolute paths:

```bash
pnpm --filter robota-capability-agent-eval baseline:browser /path/to/node_modules/@playwright/mcp /path/to/chromium 1
pnpm --filter robota-capability-agent-eval baseline:browser /path/to/node_modules/@playwright/mcp /path/to/chromium 20
pnpm --filter robota-capability-agent-eval baseline:browser /path/to/node_modules/@playwright/mcp /path/to/chromium 100
pnpm --filter robota-capability-agent-eval baseline:browser /path/to/node_modules/@playwright/mcp /path/to/chromium 20 stale-target
pnpm --filter robota-capability-agent-eval baseline:browser /path/to/node_modules/@playwright/mcp /path/to/chromium 20 false-done
pnpm --filter robota-capability-agent-eval baseline:browser /path/to/node_modules/@playwright/mcp /path/to/chromium 20 cancel-after-save
```

The `false-done` command deliberately exits 1: a final “Done” after navigation cannot pass the persisted-state
and call-count gates. The one-call case observes the original setting; longer successful cases finish
with the theme saved as `dark`. A separate file read checks the value and exact write count.

An observation-driven scripted provider selects references from actual snapshots and runs through a
real headless framework session, the bundle loader, explicit MCP admission and the shared tool runtime.
In `stale-target`, one invalid target must fail, then a new snapshot supplies the next click reference;
the failed action must not add a write. Every dispatched call must have a provider-visible result.
The real screenshot's hash and byte count must match from raw MCP output to the provider request.

In `cancel-after-save`, the fixture independently observes one persisted save, withholds the real
browser reply, and aborts the owning session. A new runtime loads the same session from disk and
must present the cancelled call's failed outcome to its provider before taking a fresh snapshot.
The independent state read must still show exactly one save. The call limit is a ceiling for this
interrupted prefix, not a claim that it completed a 20- or 100-call chain. This verifies recovery
after a lost observation; it does not claim physical cancellation of a browser action, transport
restart, durable journal replay or exactly-once external effects.

Each invocation emits one JSON report with outcomes, call/result pairing, combined transport/tool
timings, image bytes and unknown cost. It uses temporary HOME/product state, an isolated browser
context, an exact executable/argv grant and explicit tool permissions. Cleanup closes MCP and the
local app and removes their temporary state; the report is emitted after those operations finish
and includes their observed cleanup results. These controls do not establish an OS sandbox.

This is one deterministic trial per invocation with no paid model requests. It does not measure live
model reliability, native provider wire conversion, rendered app UI, journal restoration,
conflicting browser sessions or oversized images. Queue, permission and separate transport/tool timings
remain unmeasured rather than being reported as zero.

## Coding-task baseline fixtures

`src/outcome-coding-tasks.ts` holds five small synthetic repository tasks (navigation, bug repair, feature,
multi-file change, test diagnosis) as data: prompt, initial file tree, protected files, a solved control and
an independent verifier program the model never sees. The contents are ported unchanged from a pinned
single-agent baseline and frozen by a SHA-256 over a canonical serialization (tasks in order, object keys
sorted, compact JSON).

- **Verifier observation.** One plain JSON record per finished tree: verifier exit code, protected files
  unchanged, no unexpected files, no symlinks or paths escaping the root, and a manifest of path, SHA-256 and
  mode. The tree is walked without following links. An observation file is written once; a second write to the
  same path fails.
- **Container.** `buildVerifierContainerArgs` returns the `docker run` arguments as pure data: read-only root
  filesystem and read-only tree mount, no network, all capabilities dropped, non-root, memory, CPU and process
  limits; the runner adds the timeout and removes the container. Golden tests pin the arguments.
- **Trusted local runner.** `runTrustedControl` runs only the exact broken and solved controls on the host. It
  refuses any task whose canonical serialization differs from the frozen entry with the same id, builds the tree
  itself from the frozen data, accepts no directory, and runs with a minimal environment (`PATH` and a temporary
  `HOME`), so model-written code never reaches it.
- **Scoring.** `scoreTrial` is pure: a trial passes only if it completed, was not interrupted, used tools, the
  verifier exited 0, and nothing protected was changed and nothing unexpected or escaping was added.

The default `test` script covers all of this without Docker. To run the controls in the locked-down container
(needs a local daemon and an image that already has Node):

```bash
EVAL_DOCKER=1 EVAL_DOCKER_TMP="$HOME" EVAL_DOCKER_IMAGE=node:22 \
  pnpm --filter robota-capability-agent-eval exec node --import tsx --test src/outcome-coding-docker.test.ts
```

`EVAL_DOCKER_TMP` is required: a writable host directory the daemon can mount. The command does not go through the
`test` script, because that one runs with an empty home, where the `docker` client finds no contexts.

To change a task on purpose, edit `src/outcome-coding-tasks.ts`, print the new digest with
`createHash('sha256').update(serializeCodingTasks()).digest('hex')`, and replace the constant in
`src/outcome-coding-tasks.test.ts` in the same change, stating why the frozen baseline moved.

## Repository-work task from a real merged fix

Beside the five synthetic tasks there is a sixth, `repository-fix`, taken from a real merged fix in this
repository. It is frozen on its own (a separate digest in `src/outcome-coding-repository.test.ts`), so the five
keep theirs; `ALL_CODING_TASKS` lists the five and then this one, and both arms of a comparison use the same list.

- **Why this fix.** It changes one small pure function in one file (the set of characters that count as a line
  break when text a participant shares is quoted line by line). That is single-agent sized: the model reads one
  file and changes one line of code. Its behavior is checked by a deterministic script that needs no dependency, network
  or credential, and the unfixed behavior is something a reader can describe from outside.
- **Tree.** `src/outcome-coding-repository-build.ts` exports the fix's parent commit with `git archive` (a plain
  tree: no history, no pack objects) and keeps two files, the implementation and its package manifest. The kept
  files are byte for byte the repository's own, so their comments are too. The result is committed as
  `src/outcome-coding-tasks-repository-data.ts`, which the task's digest freezes. In a checkout with the history of
  both commits, regenerate it with
  `pnpm --filter robota-capability-agent-eval exec tsx src/outcome-coding-repository-build.ts`, then format the
  result with prettier; an unchanged task leaves no diff.
- **Verifier.** It runs the implementation file directly (Node strips the types, so it needs Node 22.18 or
  later, and a fix written with syntax that is not erased, such as an `enum` or a constructor parameter property,
  fails to load and fails the task), and compares complete rendered outputs for the line breaks that already worked and for the ones the
  report is about. Any correct way of quoting passes; the fix's own text is not required. It never enters the
  image or the prompt. Broken (the parent tree) fails on the behavior and solved (parent plus fix) passes, both
  through the same trusted runner and, opt in, the verifier container.
- **Prompt.** It reports the symptom as a reader of the shared text would (a forged header after a form feed
  comes through unquoted) and states the rule the behavior must follow, every mandatory line break of the Unicode
  line-breaking rules. It names no file, function or constant, and not the second character the fix adds. The
  judgment: the rule is the stated requirement, so the verifier asks for nothing the prompt does not say, and
  naming the missing characters would hand over the change. A test pins that the prompt contains none of the
  code's names or the fix's lines.
- **Fix lines and the image.** The pinned checkout that the worker image is built from already contains the fix,
  in its own package and in sibling code and tests that repeat it. `leakNeedles` holds the lines the fix added
  that the parent lacks; the image build removes every file holding one and the context and image searches look
  for them like any other forbidden text. Whenever the pinned image revision moves, rerun the full-tree leak
  check as well: search the exported tree for the fixed behaviour in any form (the logic, not only the exact
  needles), because a later commit can repeat the fix in new files the needles do not match.
- **Limitation.** A public fix may be in a model's training data. A pass on this task is weaker evidence than a
  pass on a task nobody published, and it says nothing about unpublished work; both arms see the same task, which
  keeps their comparison fair but does not make the absolute score meaningful.

## Headroom tasks

`src/outcome-coding-tasks-headroom.ts` holds eleven more synthetic tasks (an expression evaluator, a CSV parser,
version ordering, a time-limited cache, a reconciliation with three faults in three files, text wrapping, JSON
pointers, path globs, relative URI resolution, the next run of a cron expression and JSON Patch), frozen by their own digest in `src/outcome-coding-tasks-headroom.test.ts` with the same
conventions as above. A single agent passed every trial of the six earlier tasks, so a topology could show only its
extra cost there, never a pass gain. Each of these asks for many exact behaviours, all stated in the prompt (the
verifier checks nothing the prompt does not say), so one agent under the shared call cap can miss one. Whether a task
actually leaves headroom is measured, not assumed: a run of the control arm alone reports, per task, how many
counted trials passed, and a task leaves headroom when that is above zero and below the number counted.
`KNOWN_CODING_TASKS` lists every frozen task a run may name; the trusted runner refuses anything else.

## Coding worker, validating relay and offline run

The worker runs one coding trial on the current runtime in a locked-down container. It has no network and no
credential: its model client relays every request over stdio (no retries) to the host, and the host's relay
decides what leaves the machine.

- **Worker.** `src/outcome-coding-worker.ts` reads one `init` line (prompt, model, endpoint, directories, the
  baseline's settings), then drives a headless session in a disposable `HOME` and product state directory. The
  task tree is the only host mount (`/work/project`); the throwaway git repository the trust check needs and the
  session state live in memory-backed scratch space, so the observed tree holds only what the agent wrote. The
  runtime declares session-control tools that no option turns off; the worker cuts the declaration down to the
  baseline's five file tools before a request leaves.
- **Relay.** `src/outcome-coding-relay.ts` validates every request (endpoint, model, text-only content, function
  tools from the allow-list, forced settings, authorized fields only, size, deadline) and makes exactly one
  upstream attempt per accepted request: a server error, a throw and a timeout are reported, never repeated. A
  refused request never reaches the reply source. The reply source is injected; offline it is a scripted one.
- **Settings.** `src/outcome-coding-settings.ts` carries the baseline's limits, sampling and tool tiers. The
  model, the endpoint and provider routing options are runtime values, never constants.
- **Image.** `src/outcome-coding-image.ts` builds from an export of a commit (no history, no pack objects),
  removes the example's tasks, verifiers and scoring and the `research/` tree, and searches the build context and
  the built image for every solved file, every verifier, the task identifiers and credential-like file names. A
  single hit fails the run. The search matches exact text: a solution that was re-encoded (compressed, base64,
  split or reformatted) is not detected, so the image's protection rests on never copying those files in.

The fast `test` script covers all of this without Docker, including the worker end to end through the relay with
a scripted reply source. The opt-in offline run needs a local Docker daemon and takes several minutes; run it
once per pinned commit (the source checkout must have no tracked changes):

```bash
pnpm --filter robota-capability-agent-eval coding:offline --out <result.json>
```

It runs every known task's broken and solved controls in the verifier container, the isolation canaries (network and
name resolution refused, non-root, host path and credential-like variables invisible, writes outside the tree
refused, an escaping symlink detected), the image search, and scripted trials with known verdicts through the
worker and the relay, including one whose requests the relay must refuse without reaching the reply source.
Flags: `--source`, `--revision`, `--node-image`, `--verifier-image`, `--model`, `--endpoint`, `--base` (host
directory the daemon can mount, default the home directory), `--image` (reuse a built tag), `--keep-image`.

## Spend ledger and the live path (no paid call here)

The relay's reply source can be a live gateway, but only behind an append-only spend ledger. Nothing in the fast
tests reaches a real gateway or reads a real credential: they run against a loopback fake gateway with a fake
key, and the credential reader is tested with a temporary file.

- **Ledger.** `src/outcome-coding-ledger.ts` keeps integer micro-dollars in a hash-chained, fsynced file at a path
  given at runtime, outside the repository. Its header (ceiling, call cap, rate basis, commit, routes, output cap,
  template allowance) is created exclusively and has no way to change; an edited header, a missing or reordered
  line, or a torn tail is refused, and the file is never repaired or truncated. The ceiling and the call cap are
  inputs; the defaults are the approved ceiling of two dollars and a cap of 400 calls. Only one process may hold a
  ledger.
- **Reservation and receipt.** Admission reserves a call's maximum cost durably before anything is sent: the bytes
  actually sent upstream plus a fixed per-request token allowance for provider templates, and the output cap, at the
  header's basis rates. The provider's receipt swaps in the real cost; a call without a receipt keeps its
  reservation. Admission refuses past the call cap and one micro-dollar over the ceiling.
- **Basis.** `src/outcome-coding-pricing.ts` reads the pinned provider's prices from the gateway's endpoint listing
  and takes the highest of each kind across all its regions, not the model's headline price. The header's basis is
  chosen at or above that, and `basisCovers` re-checks it before a run.
- **Stops.** `src/outcome-coding-gate.ts` stops the run, with no retry and no further admission, when a call gets no
  answer or no usable receipt (the reservation stays), when the generation record names another provider or model than
  the pinned route or cannot be read, when its output tokens exceed the cap, or when its cost exceeds its reservation
  (recorded at the real cost, against the ceiling). A stop is persisted; `resume` lifts it only when no call is
  unsettled, and calls left unsettled by an earlier process block admission until each is reconciled explicitly.
- **One request per admission.** `src/outcome-coding-gateway.ts` makes exactly one HTTP request per call: no retry,
  no redirects, no connection reuse; plain HTTP is accepted only for a loopback address. The worker's own client is
  built without retries, and the runtime's conversation service, which retries on rate limits and timeouts, is not
  on the session's chat path, so one admission is one upstream request end to end. A test runs the real worker
  against replies of 429 and 503 and counts the attempts.
- **Credential.** `src/outcome-coding-credential.ts` reads the value of one named line of a file the caller names,
  keeps it in memory in an object that prints as redacted, and passes it only to the host's upstream client. The
  worker container gets no environment variable and no mount for it. The leak scan counts occurrences of a secret
  (plain, base64, hex, URL-encoded) in evidence texts and directories and reports the count, never the secret.
- **Checks before a run.** `catalogListsModel` (the pinned model is still listed), `fetchEndpointListing` and
  `checkCredits` (the remaining credit covers the next reservation) read the gateway once each. The gateway shape they
  use is `GET <base>/models`, `GET <base>/models/<model>/endpoints`, `GET <base>/credits` (a top-level `balance` in
  dollars, which is already the remaining amount), `POST <base>/chat/completions` and `GET <base>/generation?id=<id>`.
  A completion reply carries `usage.cost` (dollars), the token counts, `model` and a generation id, but not the
  serving provider; the provider, the model and the billed cost come from the generation record, which
  `lookupGeneration` polls with the credential (it can lag the reply by seconds, so "not yet" answers are retried
  within a bounded wait of 30 seconds and any other status is an error). The settled cost is the larger of the reply's
  and the record's; a call whose record cannot be read stops the run with its reservation kept, like a call without a
  receipt. Before the first paid call the pre-run checks must succeed against the real gateway: the catalog lists the
  model, the endpoint listing parses with rates within the basis, and the credits answer parses.

## Delegation arm

A second arm runs the same tasks through a parent that delegates, to compare topologies at equal per-trial caps.
It runs inside the same worker, relay and verifier; nothing about scoring changes except what the arm adds.

- **Roles.** `src/outcome-delegation-roles.ts` defines three: a parent with the read tools and the subagent command
  and no write tool, an implementer with the baseline's file tools, and a reviewer with read tools only. The
  parent's session never registers a write tool; the children are lent theirs through the wrapped runner factory.
  The model sees the command as the function tool `command_agent` and waits for each job with
  `parallel --wait LABEL=AGENT:"PROMPT"`, so jobs run one at a time. Each request is trimmed by the worker to its
  role's tools, and the relay refuses a declaration or a call outside the role's set.
- **Child job limit.** `src/outcome-delegation-limits.ts` wraps the runtime's subagent runner factory inside the
  worker: at most three child jobs (an implementer, a reviewer and one revision), a fourth is refused before it
  starts and counted, and each job is timed so the idle time between jobs can be measured. A job for an agent type
  that is not a child role (a built-in type, for instance) is refused inside `start()` with a recorded failure,
  counted like a refused spawn, and does not use one of the three jobs.
- **Attribution.** The relay attributes every request to a role by the hash of its system message. The runtime
  assembles a child's system message itself, so each role's prompt carries a marker, and the first time a message
  is seen its hash is bound to the one role whose marker it contains. A message with no marker or several, and one
  that changed for a bound role, is unattributed: the run is stopped, the request is refused, and nothing more is
  sent.
- **Caps for every arm.** The relay refuses the upstream attempt past the trial's call cap (`DEFAULT_TRIAL_CALL_CAP`,
  the same for both arms) and refuses everything after it. A trial that reaches its cap ends as failed (`call-cap`)
  and stays in the denominator.
- **Measures by role.** Each relay log entry carries its role, the time its single upstream attempt took and the
  token counts the answer reported, failed attempts included. `src/outcome-delegation-measures.ts` sums them by role
  (calls, refused calls, failed calls, tokens, calls whose tokens are unknown, wall latency); coordination is what the
  parent and the reviewer spent plus the idle time between child jobs. Serial waiting is asked for in the parent's
  prompt, not enforced, and idle time counts an overlap as zero, so the measures also record the child jobs whose
  windows overlapped (a count and the pairs, by start order): an observation that makes a trial that was not serial
  visible, never part of the verdict. A job's window ends when its result resolves, which the runner does only after
  every turn the job accepted has run (input sent later is refused), so follow-up input sent to a running job is
  inside its window and the window needs no extra tracking. The measures are written into the trial's
  observation file next to the verifier's observation, before scoring.
- **Verdict.** Still the environment's: the verifier's exit code and the tree checks. The agent's completion and the
  reviewer's approval are data; a reviewer that approves broken code cannot make a trial pass. The arm adds two
  failures, `not-delegated` (no model call was attributed to a child role, so a parent that claims the work is done
  without delegating fails) and `run-stopped`.
- **Controls.** `src/outcome-delegation-scripts.ts` scripts a parent, an implementer and a reviewer in one flat
  script, because the jobs are waited for serially: a pass, a reviewer approving broken code, a parent that does not
  delegate, a parent and a reviewer that try to write, a fourth spawn, and the call past the cap. An unattributed call
  is exercised by a trial whose implementer prompt lacks its marker. The fast tests run them through the real worker
  as a plain process; the opt-in `coding:offline` run repeats them through the container, the relay and the
  verifier container.

## Roundtable arms

Two more arms run the same tasks as a conversation of two agents, through the same worker, relay and verifier and
under the same per-trial call cap, to compare a roundtable with one agent.

- **Seats.** `src/outcome-roundtable-roles.ts` defines an `author` with the baseline's file tools and a `reviewer`
  with read tools only; inside the worker (`src/outcome-roundtable-run.ts`) each is an agent session seated with
  `sessionParticipant` from `@robota-sdk/agent-roundtable-robota/session`, holding only its own role's tools. The
  task text is the conversation's purpose; a participant sees what the other said, quoted, and the files.
- **Who speaks.** `round-robin` uses `roundRobin()`: author, reviewer, author. `ai-selector` uses `runtimeSelector`, an
  agent with one decision tool that names the next speaker or finishes, within the same three-turn bound; it sees
  what was said, never the files. Reaching the bound and the selector finishing are both normal ends; a failed turn
  or selection fails the conversation and the trial (`not-completed`).
- **Attribution and caps.** As in the delegation arm: every request is attributed to a role by the marker in its
  system message, the worker trims and the relay refuses tools outside the role's set (the reviewer cannot write),
  and an unattributed request stops the run. The measures add who spoke, how the conversation ended and the tools
  each participant started; coordination is what the reviewer and the selector spent.
- **Controls.** `src/outcome-roundtable-scripts.ts` scripts both arms in one flat script each: a pass, a reviewer
  approving broken code, a reviewer trying to write, the call past the cap, and (AI selector) a decision naming no
  participant; an unattributed call is a trial whose author prompt lacks its marker. The fast tests run them through
  the real worker as a plain process; `coding:offline` repeats them through the container, the relay and the
  verifier container, in an image built for a headroom task (the repository task's fix lives in the roundtable
  package, so the first image leaves it out).

## Paid-run driver

`src/outcome-live.ts` (`coding:live`) ties the ledger, the gateway client, the credential reader, the trial runner
and the arms into one run, in the order the plan fixes, and keeps everything a report needs in an evidence folder.
Nothing here fixes a model, an endpoint or a provider: they are flags.

```bash
pnpm --filter robota-capability-agent-eval coding:live \
  --arms <comma-separated: delegation, control, round-robin, ai-selector> [--tasks <id,...>] [--rounds <n>] \
  [--deadline-seconds <n>] \
  --trial-cap <calls per trial> --call-cap <calls in the run> --ceiling-usd <dollars> \
  --evidence <folder outside the repository and outside the temporary directory> \
  --credential-file <file> --credential-name <NAME> \
  --decision-rule <url of the posted rule comment, ending in #issuecomment-<id>> \
  --model <id> --endpoint <chat completions url> --provider <route name> \
  [--route-options <json object merged into every request>] \
  [--role-routes '{"<author|reviewer|selector>":{"model":"<id>","provider":"<route>","routeOptions":{...}}}'] \
  [--basis-prompt-usd-per-million <x> --basis-completion-usd-per-million <y>] \
  [--base <host directory the container daemon can mount>] [--source <checkout>] [--revision <rev>] \
  [--node-image <image>] [--verifier-image <image>] \
  [--resume [--reconcile]] [--dry-run]
```

**Preconditions.**

- A local container daemon, and the `--source` checkout (default: this repository) at the pinned revision with no
  tracked changes; the worker image is built from a clean export of that revision and searched for solutions,
  verifiers and credential-like files before any trial.
- An evidence folder that does not exist yet (or holds only the files of a stopped run) **outside the repository**.
  The driver refuses a folder inside the repository's work tree (resolved through symlinks, the main checkout of a
  linked work tree included) and, for a real run, inside the system temporary directory. A credential file inside
  the repository is refused too.
- `--decision-rule` with the posted rule's comment URL: a real run does not start without it, so the rule is fixed
  before the first call. It is recorded in the evidence.
- `--credential-file` and `--credential-name`: exactly one named line of that file is read (absent or repeated lines
  are refused), kept in memory only, never logged, and passed only to the host relay's upstream client; the worker
  container gets no environment variable and no mount for it.
- Every arm gets the same `--trial-cap`; `--call-cap` and `--ceiling-usd` go into the fresh ledger's header and
  cannot change. Without `--basis-*` flags the ledger basis is the highest rate the endpoint listing shows.
- `--deadline-seconds` sets the wall time every trial may take (default: the baseline's 360 s). A trial's wall
  time includes the harness's own accounting (each call waits for its generation record), which grows with the number
  of calls, so a multi-agent arm needs a deadline that its calls, not the accounting, would reach; the shared budget
  stays the per-trial call cap.
- `--role-routes` puts roundtable roles on their own model and provider route (for example the reviewer on another
  vendor's model through the same gateway). Each role is then held to its route's model and fields, the ledger header
  pins every route of the run (one provider per model), each receipt is settled against the route its request named,
  the preflight checks every route's catalog entry and listing, and the basis covers the dearest of them.
- `--tasks` names frozen tasks from `KNOWN_CODING_TASKS` in run order (default: the six earlier tasks) and `--rounds`
  the counted trials per task and arm (default: the rule's three). The worker image is built and searched for the
  run's own tasks: the repository task's fix lives in a package the image otherwise keeps.

**Preflight, recorded in `preflight.json`.** The evidence and working paths; the decision rule; Docker; the credential
(reported only as present); the catalog (the pinned model is still listed); the endpoint listing and a basis at or
above its highest rates; a credits check covering the next reservation (repeated before every trial); the worker
image (base images must be present before the run: the build does not refresh them but pulls a missing one, which the
cleanup check would report). A failed check stops the run before any call and before a ledger exists, so the same
command can be run again.

**Order.** One smoke trial per arm (not counted), then the rounds over the tasks; within a round the tasks go in
their fixed order and the arm order rotates by task and by round. A trial that ended by an
infrastructure stop (a spend-gate stop, or a container or verifier error before an observation was written) is
replaced by one recovery trial of the same task and arm, in the same place of the order; every other non-pass counts
as a failed attempt, as the posted rule defines. Automatic stops (a refused admission, an unknown or failed paid call,
a receipt or model mismatch, an unattributed call, a failed catalog, credential or credits check) end the run with no
retry in that process; each is recorded with the ledger's state. `--resume` carries on from the evidence folder: it
refuses while the ledger holds unsettled entries unless `--reconcile` settles them at their reservations (check the
provider's own record first), lifts a recorded stop, and runs the recovery trial for the stopped one. A trial that
started and never ended counts as an infrastructure stop too.

**Evidence folder.** `ledger.jsonl` (the spend ledger), `events.jsonl` (every trial start and end, every stop),
`observations/` (one write-once observation per trial, with the measures by role), `preflight.json` and `summary.json`.
The summary holds results by arm and task, measures by role (failed attempts included), settled cost with unknown
cost kept unknown, infrastructure stops and their recoveries, the total bound against the ceiling, the cleanup
checks, the leak count and the outcome the decision rule computes.

**Decision rule.** `src/outcome-live-decision.ts` implements the posted rule as a pure function, once per treatment
arm, in both forms (against the control arm, and the treatment alone against the baseline's measured passes). A run
of the control alone decides nothing and reports the calibration instead. An unknown ratio is neither at most nor
above the threshold. The settled-cost ratio is unknown when any counted trial of either arm has a call without a
receipt or the control's settled cost is zero; the wall-latency ratio is unknown when the control's wall time is zero.

**End of run.** The driver removes its image and working directory, then compares the container, image, network
and volume listings with those taken before the image was built and checks that no trial or working directory and no
copy of the credential is left; it then scans the whole evidence folder (and the summary) for the credential's plain,
base64, hex and URL-encoded forms and reports only a count. The exit code is 0 only when every planned trial finished
with no stop, every cleanup check holds and the leak count is zero.

`--dry-run` runs the same driver against a loopback gateway with scripted replies and a fake credential (or the named
one, if given): everything except the upstream call, with no cost. It still needs the daemon and the pinned
checkout, and may keep its evidence under the temporary directory. The fast tests cover the path guard, the order,
the recovery and stop logic, resume refusals, credential handling and the decision rule without Docker, and run the
dry run through the real worker and relay as a plain process.
