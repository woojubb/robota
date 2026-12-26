# Rehearsal of the release and the pin move (2026-12-26)

## copy

<scratch>/rehearsal/copy

## tarballs

<scratch>/rehearsal/tarballs

## registry

RUNNING, left up for the next stage: pid 62973 on 127.0.0.1:58766 (pid in <scratch>/rehearsal/registry.pid, port in .../rehearsal/registry.port, log in .../rehearsal/logs/registry.log). Stop it with `kill 62973` when finished.

Using the copy:
- The copy's committed .npmrc already ends with `@robota-sdk:registry=http://127.0.0.1:58766/`. No environment variable is needed for the registry.
- Shell: `export PATH=$HOME/.volta/bin:$PATH` gives node v22.23.5 and pnpm 10.34.9.
- Reinstall: `~/.local/bin/worktree-deps install --at <copy> $(cat <scratch>/rehearsal/install-packages.txt)`. The tool accepted this directory outside a git worktree.
- One suite: `<scratch>/rehearsal/run-suite.sh <package dir> <log name> [vitest args]`. It writes logs/<name>.log and .json. HOME and the product variables are made disposable by the repository's test-environment.mjs.

If the registry is restarted it takes a new random port. The .npmrc line and the 19 lines in pnpm-lock.yaml that name 127.0.0.1:58766 must then be changed. That lockfile must never be copied into the real pin-move PR.

The copy has 5 commits: the export, changesets moved aside, versions generated, stand-in registry, pins moved. The work tree is clean. The generated product workspace is .../rehearsal/workspace.

## versionPlan

Source commit: e265235939a08e9109eefa8dc9bba36338eb58fd. `pnpm run version` took about 1 s. No package crosses a major.

22 SDK packages get a version:
| package | from | to |
|---|---|---|
| agent-core | 3.6.0 | 3.7.0 |
| agent-executor | 3.2.5 | 3.3.0 |
| agent-framework | 3.7.0 | 3.8.0 |
| agent-interface | 3.6.0 | 3.7.0 |
| agent-keyring | 3.2.2 | 3.2.3 |
| agent-mcp | 3.3.0 | 3.4.0 |
| agent-os | 3.4.0 | 3.4.1 |
| agent-plugin | 3.3.0 | 3.4.0 |
| agent-product | 4.0.1 | 4.1.0 |
| agent-provider | 3.5.2 | 3.6.0 |
| agent-remote-pairing | 3.3.0 | 3.3.1 |
| agent-roundtable-acp | 0.1.0 | 0.1.1 |
| agent-roundtable-robota | 3.4.0 | 3.5.0 |
| agent-session | 3.6.0 | 3.6.1 |
| agent-session-analytics | 3.3.0 | 3.3.1 |
| agent-subagent-runner | 3.3.0 | 3.4.0 |
| agent-telemetry-otel | 3.3.0 | 3.3.1 |
| agent-tools | 3.3.5 | 3.4.0 |
| agent-transport | 4.2.0 | 4.3.0 |
| agent-ui-terminal | 3.4.2 | 3.5.0 |
| agent-ui-web | 3.5.2 | 3.5.3 |
| product-config | 3.2.2 | 3.2.3 |

Also moved: the private, unpublished @robota-sdk/agent-app 3.0.18 -> 3.0.19 (see skillProblems).

No new version: agent-organization 3.2.1 and agent-roundtable 3.4.1 (public SDK); agent-cli 4.4.0; every other private package and app, including agent-local-host 3.2.0, agent-gui-web 3.0.12, agent-organization-host 3.0.12, agent-provider-replay 3.0.12 and agent-provider-native-runtime 0.0.0.

Changesets moved aside: 36 of 122, now in <scratch>/rehearsal/aside, listed in .../rehearsal/moved.txt. Rule: the front matter names @robota-sdk/agent-cli or one of the private workspace packages it depends on (agent-local-host, agent-gui-web, agent-organization-host, agent-provider-native-runtime, agent-provider-replay). No changeset names both an SDK package and one of these, so nothing needs splitting.
- 24 name agent-cli only: a-committed-worktree-is-kept-by-the-cli, a-host-says-how-long-a-link-handshake-may-take, a-host-says-how-long-its-broker-may-be-silent, a-host-says-when-a-subagent-worker-is-late, a-session-that-is-left-is-named, a-typed-line-ends-when-its-terminal-goes, device-mesh-says-why-a-link-was-refused, devices-take-their-phrase-source, errors-reach-the-terminal-sanitized, exit-shuts-down-on-windows, failed-runtime-start-says-why, forwarded-start-takes-a-deadline, hosted-posture-windows-and-linked-grant-files, organization-control-scheduler, overlapping-language-changes-keep-the-restart, remote-control-says-why-a-device-was-dropped, secure-commands-name-windows, serve-names-its-websocket-address, serve-takes-port-zero, server-modes-end-when-their-client-goes, settings-language-asks-the-command, the-cli-over-acp-takes-the-editors-spelling, windows-console-answers-a-confirmation, windows-paths-in-one-form.
- 5 name agent-local-host only: broker-shared-directory, broker-silence-limit, broker-stop-and-closed, native-owner-deadline, one-deadline-for-a-runtime-operation.
- 7 name both: control-request-out-of-time, every-wait-takes-its-callers-limit, one-directory-spelling, started-runtime-waits-for-its-launcher, windows-background-sessions-stay, windows-control-reads-before-it-judges, windows-receives-into-a-private-directory.

CHANGELOG reading (agent-core 3.7.0, agent-framework 3.8.0, agent-provider 3.6.0). Nothing untrue found. I compared part of the statements with the source: the limit checks and their options, `readBootId`'s second argument, `openChildBeacon`, `shutdownSessionBounded` and its outcomes, the removal of `SessionSlot.replace`, zero for `BackgroundProcess`, two minutes for git. I did not check the 'used to' halves of the sentences or the behaviour entries. Readability points:
1. agent-framework ends its patch list with 26 `Updated dependencies [hash]` lines and agent-provider with 10. In the copy they all carry one hash because the copy has one commit; in the real repository they carry different hashes, but the noise stays.
2. agent-core describes hook timeouts in two overlapping patch entries: 'A command hook that times out reports it once its process has ended ...' and the last sentence of 'What is over now ends'.
3. Multi-package changesets are printed whole in every package, so a reader of agent-core finds text on `ChildProcessSubagentRunner`, `Grep`, `Write`/`Edit`, `MCPConnectionSupervisor` and `Session.shutdown()`, none of which agent-core exports. The 'installs the other @robota-sdk packages at exactly the versions' text is repeated in 17 packages.
4. In agent-framework the edit-checkpoint / permission-classifier / `scriptedSession` entry starts directly with a nested list and has no lead sentence, so it renders as a bullet inside an empty bullet.
Also seen in agent-transport 4.3.0: `createWsTransport` takes a new REQUIRED `pendingBytes` and `isOverPendingBudget` is removed, both under Minor. That matches the owner's rule that breaking changes ship as minor.

## releaseCheck

Exit 0 after 47 s, in the generated workspace <scratch>/rehearsal/workspace. Full log: <scratch>/rehearsal/logs/4b-release-check.log. I ran `pnpm release:check --pack-dir <tarballs>` so that the tarballs land in a known place. End of the output:

✅ Checked prepublishOnly hooks and repository on 25 publishable package(s) (9 private package(s) skipped, of 34 in the workspace)
✅ Publish safety check passed
✓ 24 tarballs are the whole sdk component and name their siblings exactly
✓ 22 to upload, which pass the layout checks and load as they will be installed:
  agent-core@3.7.0, agent-executor@3.3.0, agent-framework@3.8.0, agent-interface@3.7.0, agent-keyring@3.2.3, agent-mcp@3.4.0, agent-os@3.4.1, agent-plugin@3.4.0, agent-product@4.1.0, agent-provider@3.6.0, agent-remote-pairing@3.3.1, agent-roundtable-acp@0.1.1, agent-roundtable-robota@3.5.0, agent-session@3.6.1, agent-session-analytics@3.3.1, agent-subagent-runner@3.4.0, agent-telemetry-otel@3.3.1, agent-tools@3.4.0, agent-transport@4.3.0, agent-ui-terminal@3.5.0, agent-ui-web@3.5.3, product-config@3.2.3 (all @robota-sdk/)
✓ loaded with the registry's own tarballs of 1 siblings they name: @robota-sdk/agent-roundtable@3.4.1
The tarballs to upload are in <scratch>/rehearsal/tarballs; nothing was published.

The 22 names and versions equal the version plan. The directory holds those 22 .tgz files and versions.json.

## pinMove

`node scripts/product/adopt-sdk-pins.mjs --apply`: exit 0 in 6 s. The lockfile step refused nothing: no `split` line, and no lockfile entry outside @robota-sdk changed version. The following install took under 3 s. Log: <scratch>/rehearsal/logs/5a-adopt.log.

Moved in 21 manifests:
- packages/agent-cli: all 18 pins
- packages/agent-local-host: 8 (core, framework, interface, keyring, os, remote-pairing, session, transport)
- packages/agent-gui-web: 5 (ui-web, core, framework, transport, product-config)
- packages/agent-provider-native-runtime: 3 (core, os, session)
- packages/agent-provider-replay: 2 (core, session)
- apps/agent-app: 6 (framework, keyring, session, transport, ui-web, product-config)
- examples: batch-processor, cli, discord-bot, express, github-pr-reviewer, nextjs, slack-bot, telegram-bot, websocket-chat (framework, provider, tools each)
- examples/capabilities: decision-agent (core, provider, tools), multi-surface-deploy (framework, provider, tools, transport), openai-compatible-gateway, stateless-turns and streaming (core, provider each), sandboxed-tools (core, framework, tools)

Not moved: agent-organization-host, whose only pin is agent-organization 3.2.1. examples/capabilities/agent-eval uses workspace links, so it has no pins.

@robota-sdk/workflows stays at 0.0.9 and qualifies on this evidence: its peers are ^3.3.0 for core, framework, interface, provider and tools, which admit the new versions, and every name it imports from agent-core, agent-core/node, agent-framework and agent-tools/node exists in the new packages. It needs no move in this pin PR. I did not generate a product workspace after the pin move.

## passed

No sdk-defect was found by any check that ran.

On the moved pins, no source changed. Logs are in <scratch>/rehearsal/logs.

packages/agent-cli:
- build of the private packages it imports: ok, 3 s
- typecheck: ok, 2 s
- eslint: 1 error (F1), 17 s
- build: ok, 3 s
- `vitest run`, once, 192 s: 478 files passed, 1 failed (F2), 7 skipped; 4520 tests passed, 1 failed, 69 skipped
- inside that run: cli-wire-replay 2/2 (final-delta cache usage and /cost; tool approval, stream cancel and follow-up in terminal and print mode) and dev-launcher 3/3

Typecheck green, about 1 s each: agent-local-host, agent-gui-web, agent-provider-native-runtime, agent-provider-replay, agent-organization-host, apps/agent-app.

ESLint green: the same six, with agent-gui-web linted from the repository root (F4).

Build green: apps/agent-app, 2 s.

Unit suites green, once each:
- agent-local-host: 559 passed, 16 skipped, 16 s
- agent-provider-native-runtime: 163 passed, 1 skipped, 1 s
- agent-provider-replay: 12 passed, 1 s
- agent-organization-host: 145 passed, 5 s
- agent-gui-web: 151 passed, 3 s
- apps/agent-app: 204 passed, 1 s

Examples: all 17 typecheck, agent-eval only after its workspace dependencies were built (F3). The other 16 took 2 s.

Preparation: first install 7 s, version plan 1 s, workspace generation 11 s, release:check 47 s, pin move 6 s, second install 3 s.

## skillProblems

Skill (.agents/skills/release/SKILL.md):
1. It does not say what to do with a changeset of the desktop app. `a-remote-connection-opens-within-five-seconds.md` names only @robota-sdk/agent-app, which is private but is not bundled by the CLI (the app depends on the CLI). Read literally it stays, so the SDK release bumps agent-app 3.0.18 -> 3.0.19 with no tag that would build it. The recent agent-app changelog commits I looked at are mostly CLI/app releases, so moving it aside looks right. The skill should name the app. If it is moved aside, 37 files move and the SDK plan does not change.
2. 'The private packages it bundles' is not listed anywhere; I derived it from the `workspace:` entries in packages/agent-cli/package.json.
3. The skill asks for `pnpm release:check` in a generated product workspace but gives neither the generate command nor how to load its environment. The command is `pnpm exec tsx scripts/product/generate-workspace.mjs --env <product.env> --out <dir> --github-env <file>`. The file it writes holds KEY=value lines with unquoted JSON and spaces, so a shell cannot source it; I loaded it with a small Node script (.../rehearsal/release-check.mjs). The product.env came from an earlier release's scratch files.
4. Without `--pack-dir` the tarballs go to a random temporary directory that is named only in the last lines of the output. `pnpm release:check --pack-dir <empty dir>` works; the skill and content/development/README.md do not mention it.
5. The skill says to keep the exact npm aliases when Changesets warns. It does warn, with a long repeated list of 'must depend on the current version of ...' lines for every pinned module. Harmless and as described.

Recipe (robota-cutover-rehearsal/README.md):
6. Step 3 does not say to move the CLI changesets aside; the skill does.
7. Step 4 (build and pack each package by hand) is replaced by `release:check --pack-dir`, which packs all 24 and keeps only the 22 to upload. The stand-in registry needs exactly those: it refuses a version npm already has.
8. Step 8's direct call of verify-tarballs.mjs is no longer needed; release:check does it.
9. Step 7's `@robota-sdk/agent-cli^...` build does not cover the examples: agent-eval needs `pnpm --filter 'robota-capability-agent-eval^...' run build` first.
10. The stand-in takes a random port that is then written into the lockfile, so it cannot be restarted without editing the lockfile. A fixed port argument would remove that.

pin-move-collected.md is partly outdated: `slot.replace` in acp-mode.ts is already `slot.moveTo(next)` at the tip.

## notRun

- The work listed in pin-move-collected.md was not applied or tested: bounds for `mcp.callTimeoutMs` and `mcp.autoBackgroundMs`, the checks of `subagentReadyTimeoutMs`, `brokerTimeoutMs` and `linkHandshakeTimeoutMs`, `shutdownSessionBounded` in serve mode, the link-end wording, `takeFormat`, and the comments and documents. Green suites do not show that these are done. By that list, a setting of 0 or a too-long value that the CLI accepts today will be refused by the new SDK, and no existing test failed for it.
- The commit on origin/fix/settings-rule-removal-runs-the-command was not applied.
- Not run: `test:bin` / installed-CLI acceptance, Bun builds and headless tests, all e2e scripts of agent-gui-web and agent-app, the CLI verification scenarios, the native-runtime qualification (needs a real sign-in), and suites of the examples.
- Only macOS arm64 was covered. The 69 skipped agent-cli tests were not examined one by one.
- No product workspace was generated from the moved pins.
- No comparison run on the old pins, so 'older than this release' for F5 is a judgement from the messages and not a measurement.
- No failing file was run a second time; the first output was enough for both product failures.
- The SDK packages' own unit suites were not run; the task did not ask for them.
- Nothing was published, tagged, dispatched or repaired. The source checkout is unchanged.

## failures

- **F1** [product] packages/agent-cli/src/devices/device-mesh.ts:525 (eslint, `pnpm run lint` in packages/agent-cli)
  - error: Promises must be awaited, end with a call to .catch, end with a call to .then with a rejection handler or be explicitly marked as ignored with the `void` operator (@typescript-eslint/no-floating-promises). It is the only eslint error in the package; the 2 no-console warnings in e2e tests do not come from the pins.
  - evidence: The line is `started?.close();` in the `close` of the running mesh. SDK change on purpose: agent-transport 4.3.0, changeset relay-close-waits-for-its-endpoint.md: `DiscoveringMeshRelay.close()`, and so the relay `startLanMeshRelay` returns, now gives a promise that settles when the signaling port is free. The start-up failure path in the same file already awaits it through `closeStarted`. The promise in mesh-lan-listener.ts only resolves, so I see no unhandled-rejection risk from it. The repair must decide between `void` (as for `internet.turn?.close()` two lines below) and making the mesh's own close wait. Log: logs/6c-cli-lint.log.

- **F2** [product] packages/agent-cli/src/secure/__tests__/process-local-sealer.test.ts:202, case 'ProcessLocalArtifactSealer > offers no write grant, so the subagent runner refuses it as a log sealer'
  - AssertionError: expected [Function] to throw error matching /cannot hand its sealing to a subagent/ but got "Cannot destructure property 'timeoutMs' of 'e.request' as it is undefined."
  - evidence: The test calls `runner.preflight({} as never)`, a job without its required `request`. SDK change on purpose: agent-subagent-runner 3.4.0, changeset subagent-limits-are-checked-where-they-are-taken.md: `preflight` first runs `requireJobTimeLimit(job)`, which reads `job.request.timeoutMs`, and only then `preflightStartPayloadSealing`. The type requires `request`, and only the `as never` cast hides its absence, so this is the test's fixture and not an SDK defect. A job of the shape `{ request: {} }` should reach the sealing check; I did not try it. The refusal under test is still in the code. Log: logs/6e-cli-tests.log line 1079.

- **F3** [test-of-the-copy] examples/capabilities/agent-eval, `tsgo --noEmit` in the first `pnpm run examples:typecheck`
  - error TS2307: Cannot find module '@robota-sdk/agent-framework' (and agent-core, agent-mcp, agent-tools, agent-product, agent-provider) or its corresponding type declarations, with the implicit-any errors that follow from it
  - evidence: A missing build: this example depends on the SDK by `workspace:^`, not by a pin, and I had built only what agent-cli imports. After `pnpm --filter 'robota-capability-agent-eval^...' run build` its typecheck is green with no source change. Logs: 6g-examples-typecheck.log (red), 6g-eval-typecheck.log (green).

- **F4** [test-of-the-copy] packages/agent-gui-web, `pnpm run lint` (`eslint . --max-warnings 0`), an extra check I added
  - FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory, at about 4 GB after 16 s
  - evidence: Not caused by the pins. The same package linted from the repository root, as the root `lint` script does it, passes in 7 s (logs/6i-gui-lint-from-root.log). The likely cause, not proven, is that ESLint reads .eslintignore only from its working directory, so run inside the package it also lints the bundle in dist/ that I had just built. That would happen in any checkout with a built dist.

- **F5** [unknown] examples/nextjs, `next build`, an extra check I added (the task asked only for the typecheck of the examples)
  - Failed to compile: ./app/api/chat/route.ts 1:1 'All imports in the declaration are only used as types. Use `import type`' (@typescript-eslint/consistent-type-imports); ./components/chat.tsx 43:14 'Unexpected constant condition' (no-constant-condition)
  - evidence: It fits none of the three classes. `next build` compiled successfully and then applied the repository's ESLint rules to two example files that the pin move does not touch, so it looks older than this release; I did not run it on the old pins to prove that. The example's typecheck passes. Log: logs/6g-examples-build.log. The build of examples/nextjs was the only one of the example builds that failed.

# Prepared product part

## status

pushed

## branch

chore/product-part-of-the-pin-move

## head

6095d99ad7d88629d34428375069c3bce09e4e5a

## commits

On origin/develop 3a6d6601c (develop had not moved when I pushed):
50c14cd02 fix(agent-cli): the Settings screen deletes a rule through /permissions (cherry-pick of 23d71385c, no conflict)
3ddbf9aec fix(agent-cli): the closing mesh says it does not wait for its relay
24a38b514 test(agent-cli): the sealer's refused job has the request every job has
b61f9bb8f fix(agent-cli): a host's limit no timer holds is refused by the host's name for it
988bd9544 fix(agent-cli): the two MCP time settings are bounded where they are read
4661d7fe2 docs(changeset): MCP servers are approved once more after the upgrade
6095d99ad test(agent-cli): comments no longer wait for the SDK the pins move to

## repaired

F1: packages/agent-cli/src/devices/device-mesh.ts now has `void started?.close()` in the running mesh's close, like the TURN relay two lines below it. It follows the agent-transport change by which DiscoveringMeshRelay.close() gives a promise. That promise cannot reject, because it catches internally. The failed-open path still waits for the close.
F2: in process-local-sealer.test.ts the fixture job is `{ request: {} }`. It follows the agent-subagent-runner change by which preflight reads job.request.timeoutMs first. The sealing refusal under test is reached and passes.
F3, F4, F5: not classified `product`, so nothing was changed.
Prepared commit: its deletion case passes on the copy.

Required with the pins:
- `hostLimitsOf` checks brokerTimeoutMs (0 kept), subagentReadyTimeoutMs and linkHandshakeTimeoutMs with requireTimerLimit, each under its own name. The cases are in startup/__tests__/host-limits.test.ts: both ends of the range, -1, 1.5, NaN, Infinity, 2^31 and 0 for each limit.
- mcp-settings.ts bounds mcp.callTimeoutMs at 1 to 2147483647 and mcp.autoBackgroundMs at 0 to 2147483647. A bad value is reported under its key and file. Cases added.
- The ranges are stated in cli-options-types.ts, desktop-host.ts, agent-cli docs/SPEC.md and content/guide/mcp.md.
- The comments the collected list names as false are corrected, plus two of the same kind it did not name: desktop-secure-owner.test.ts and the second case of secure-runtime-launch.test.ts.
- Changesets, all agent-cli only: three pending host-limit files have their sentence extended. New files are mcp-settings-say-their-range.md, mcp-servers-are-approved-once-more.md, and settings-screen-asks-the-command.md from the prepared commit.

## finalChecks

All on the rehearsal copy with the moved pins. I first brought its packages/ and content/ to the branch, which includes develop's one merge after the copy was made (#5783); the added and removed lines were compared and are the same. .changeset/ was left out.
- packages/agent-cli `pnpm run typecheck`: exit 0, 1 s.
- packages/agent-cli `pnpm run lint`: exit 0, 18 s, 0 errors, and the same 2 no-console warnings as before.
- packages/agent-cli `vitest run`, once, whole package: exit 0, 193 s. 481 files passed, 7 skipped; 4569 tests passed, 69 skipped, 0 failed. Log: <scratch>/rehearsal/logs/branch-cli-tests.log
- Typecheck of agent-framework (only a test comment changed there): exit 0, 2 s. Typecheck of agent-local-host (unchanged): exit 0.
- In the worktree, check-repository-language.mjs: clean.
- `git diff --name-only origin/develop...HEAD`: no manifest, lockfile or .npmrc.

One red on the way: 17 cases I had just written in host-limits.test.ts anchored the message at its start, but ConfigurationError puts 'Configuration Error: ' before it. I corrected the assertion, and the file passed 33/33 before the full run.

Not run:
- The suites of the other modules, whose source did not change since the rehearsal.
- Bun builds, installed-CLI acceptance, e2e scripts, Windows and Linux.
- The branch on the old pins. It cannot typecheck there, because requireTimerLimit and LONGEST_TIMER_MS are not in the pinned agent-core.
- Prettier.

## leftForAfter

- packages/agent-cli/src/modes/ (not touched): use shutdownSessionBounded in place of the command line's own race; pass `shutdown` to startRuntimeHost in serve-mode.ts.
- Owner-link deadlines: openRegisteredOwnerLink and openRegisteredSpawnerLink in agent-local-host still give agent-transport no limit, so an opening keeps ten seconds. The corrected test comments say so.
- agent-local-host RuntimeCustody: a check of handshakeTimeoutMs and closeFlushTimeoutMs in its constructor. linkHandshakeTimeoutMs is already refused before it gets there, and only tests set the other. Its local LONGEST_TIMER_MS and MAX_TIMER_DELAY_MS can become the shared constant.
- Link-end reasons: devices/link-end.ts, device-mesh-host.ts, mesh-messaging.ts.
- takeFormat in user-local-direct-command.ts: still correct on the new SDK, now redundant because the command returns `format`.
- Test rewrites: subprocess-trace-propagation, subagent-project-fork and subagent-ready-limit-of-the-host, then delete helpers/followed-children.ts. server-modes-leave-a-held-hook can import openChildBeacon from agent-core/testing.
- packages/agent-ui-terminal/src/__tests__/pty/session-attach.ptytest.ts, about line 178: the Windows skip and its comment about the pinned SDK's 200 git starts become outdated with the pin move. Removing the skip needs a measurement on windows-2025, so I left both.

## registryStopped

Yes. I sent `kill` to pid 62973 after confirming it was cutover-registry.mjs. The process is gone and nothing listens on 127.0.0.1:58766. The copy stays in place with a clean tree and one added local commit, 'product part of the pin move'. A reinstall there needs the registry started again and the port changed in .npmrc and the lockfile.

## decisions

- F1 uses `void`, not a wait: the mesh handle's close() is synchronous by contract, the TURN relay's close there is already not awaited, and the scout brief keeps the endpoint's own close out of scope.
- The refusal cases for the three host limits are in host-limits.test.ts, which already runs once per limit and is typed so that a new limit needs a case. The collected list had proposed the two per-limit files.
- mcp.autoBackgroundMs above the longest timer is refused, as the task asks. By reading, the bound is not strictly needed: once callTimeoutMs is bounded, such a value is always at or above it, and the handoff is then off with a diagnostic. The visible effect is that someone who wrote a huge number to mean 'never hand off' now gets a reported problem, that file's `mcp` object discarded and the default two minutes. 0 is the documented way to turn it off.
- An invalid MCP value keeps the existing policy: it is reported and that file's whole `mcp` object is ignored; the start is not aborted.
- The new changeset on repeated MCP approvals follows the agent-mcp fingerprint change. I confirmed in the SDK source that the fingerprint carries a version bumped so that no old value can match.
- The cherry-picked commit also changes a comment in one agent-framework test file. It is no SDK source change and names no SDK package in a changeset, so I kept it as prepared.

## sdkDefects
