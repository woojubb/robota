# Third read: e26523593..605c6eeb6 (2026-12-26)

## release check on the head

{
 "exitCode": 0,
 "duration": "release:check took 48 s. The skill's whole block (workspace generation plus check) took 59 s. The dependency install of the copy before it took about 7 s. The check was run once, in the foreground.",
 "outputTail": "packages/agent-ui-terminal build: \u2139 tsconfig: tsconfig.json\npackages/agent-ui-terminal build: \u2139 Build start\npackages/agent-ui-terminal build: \u2139 dist/node/index.js        218.35 kB \u2502 gzip: 64.45 kB\npackages/agent-ui-terminal build: \u2139 dist/node/index.js.map      1.08 MB\npackages/agent-ui-terminal build: \u2139 dist/node/index.d.ts.map    8.34 kB \u2502 gzip:  2.72 kB\npackages/agent-ui-terminal build: \u2139 dist/node/index.d.ts       67.05 kB \u2502 gzip: 19.17 kB\npackages/agent-ui-terminal build: \u2139 4 files, total: 1.38 MB\npackages/agent-ui-terminal build: \u2714 Build complete in 956ms\npackages/agent-ui-terminal build: Done\n\u2705 Checked prepublishOnly hooks and repository on 25 publishable package(s) (9 private package(s) skipped, of 34 in the workspace)\n\u2705 check-pnpm-publish.sh exists\n\n\u2705 Publish safety check passed\n\u2713 24 tarballs are the whole sdk component and name their siblings exactly\n\u2713 22 to upload, which pass the layout checks and load as they will be installed:\n  @robota-sdk/agent-core@3.7.0\n  @robota-sdk/agent-executor@3.3.0\n  @robota-sdk/agent-framework@3.8.0\n  @robota-sdk/agent-interface@3.7.0\n  @robota-sdk/agent-keyring@3.3.0\n  @robota-sdk/agent-mcp@3.4.0\n  @robota-sdk/agent-os@3.5.0\n  @robota-sdk/agent-plugin@3.4.0\n  @robota-sdk/agent-product@4.1.0\n  @robota-sdk/agent-provider@3.6.0\n  @robota-sdk/agent-remote-pairing@3.4.0\n  @robota-sdk/agent-roundtable-acp@0.1.1\n  @robota-sdk/agent-roundtable-robota@3.5.0\n  @robota-sdk/agent-session@3.7.0\n  @robota-sdk/agent-session-analytics@3.3.1\n  @robota-sdk/agent-subagent-runner@3.4.0\n  @robota-sdk/agent-telemetry-otel@3.3.1\n  @robota-sdk/agent-tools@3.4.0\n  @robota-sdk/agent-transport@4.3.0\n  @robota-sdk/agent-ui-terminal@3.5.0\n  @robota-sdk/agent-ui-web@3.5.3\n  @robota-sdk/product-config@3.2.3\n\u2713 loaded with the registry's own tarballs of 1 siblings they name:\n  @robota-sdk/agent-roundtable@3.4.1\nThe tarballs to upload are in <scratch>/release-sdk/head-check/run.VLXCgL/tarballs; nothing was published.",
 "wouldUpload": "22 packages: agent-core 3.7.0, agent-executor 3.3.0, agent-framework 3.8.0, agent-interface 3.7.0, agent-keyring 3.3.0, agent-mcp 3.4.0, agent-os 3.5.0, agent-plugin 3.4.0, agent-product 4.1.0, agent-provider 3.6.0, agent-remote-pairing 3.4.0, agent-roundtable-acp 0.1.1, agent-roundtable-robota 3.5.0, agent-session 3.7.0, agent-session-analytics 3.3.1, agent-subagent-runner 3.4.0, agent-telemetry-otel 3.3.1, agent-tools 3.4.0, agent-transport 4.3.0, agent-ui-terminal 3.5.0, agent-ui-web 3.5.3, product-config 3.2.3",
 "planMatches": true,
 "planDifferences": "None. A script compared the plan (22) with the list the check printed (22) and with name and version inside each packed tarball (22): no difference in either comparison.",
 "siblingSpecifiers": "RUNTIME `dependencies` (51 entries): every one is an exact version equal to the sibling's version in this release, or to the registry version for agent-roundtable (3.4.1).\n- agent-core: none\n- agent-executor: agent-core 3.7.0, agent-os 3.5.0, agent-interface 3.7.0\n- agent-framework: agent-core 3.7.0, agent-interface 3.7.0, agent-executor 3.3.0, agent-os 3.5.0, agent-session 3.7.0, agent-tools 3.4.0, agent-roundtable 3.4.1\n- agent-interface: agent-core 3.7.0\n- agent-keyring: none\n- agent-mcp: agent-os 3.5.0, agent-core 3.7.0\n- agent-os: none\n- agent-plugin: agent-core 3.7.0\n- agent-product: agent-core 3.7.0, agent-framework 3.8.0, agent-tools 3.4.0, agent-session-analytics 3.3.1, agent-interface 3.7.0, agent-session 3.7.0\n- agent-provider: agent-core 3.7.0\n- agent-remote-pairing: none\n- agent-roundtable-acp: agent-os 3.5.0, agent-roundtable 3.4.1\n- agent-roundtable-robota: agent-core 3.7.0, agent-roundtable 3.4.1, agent-session 3.7.0\n- agent-session: agent-core 3.7.0, agent-interface 3.7.0, agent-os 3.5.0\n- agent-session-analytics: agent-core 3.7.0, agent-interface 3.7.0\n- agent-subagent-runner: agent-core 3.7.0, agent-os 3.5.0, agent-interface 3.7.0, agent-executor 3.3.0, agent-framework 3.8.0\n- agent-telemetry-otel: agent-core 3.7.0, agent-interface 3.7.0\n- agent-tools: agent-core 3.7.0, agent-os 3.5.0\n- agent-transport: agent-core 3.7.0, agent-keyring 3.3.0, agent-interface 3.7.0, agent-remote-pairing 3.4.0\n- agent-ui-terminal: agent-core 3.7.0, agent-interface 3.7.0, agent-framework 3.8.0, agent-transport 4.3.0\n- agent-ui-web: agent-core 3.7.0, agent-interface 3.7.0, agent-transport 4.3.0\n- product-config: none\n\nNOT EXACT: 7 ranges, all in `devDependencies`, which npm does not install for consumers of a published package:\n- agent-framework: agent-provider ^3.6.0, agent-provider-replay ^3.0.12, agent-transport ^4.3.0, agent-session-analytics ^3.3.1\n- agent-roundtable-robota: agent-tools ^3.4.0\n- agent-ui-terminal: agent-os ^3.5.0, agent-product ^4.1.0\n\nNo `workspace:` specifier anywhere in any packed package.json. No peerDependencies, optionalDependencies, peerDependenciesMeta, bundled or override entry names the scope. No tarball depends on agent-organization. Registry versions read with `npm view`: agent-roundtable 3.4.1, agent-organization 3.2.1.",
 "skillProblems": "None: the generate command, the `env $(grep ...)` line and `pnpm release:check --pack-dir` worked as written.\nTwo deliberate deviations of mine:\n1. `gh variable get PRODUCT_BUILD_ENV` was not run, as instructed, so that line and whether the live variable still equals the file are unverified. I copied <scratch>/rehearsal/product.env, which per the rehearsal report came from an earlier release's scratch files; it is byte-identical to release-sdk/product.env, dated 


## versions-and-changelogs

- **version-1** [NIT] (-) packages/agent-ui-web/CHANGELOG.md:: A note written for several packages reads with a dangling reference in one package's changelog: 'The React types that the declarations of these packages import ...'. The same text is in packages/agent-ui-terminal/CHANGELOG.md. A reader of either changelog cannot tell which packages are meant. The instruction that follows (install @types/react beside the package) is right for both, so nobody is told to do something wrong. No change is needed for the release.
  - evidence: Entry 6392cc8 in the 3.5.3 section of agent-ui-web and the 3.5.0 section of agent-ui-terminal at 605c6eeb6. agent-ui-web's manifest at 605c6eeb6 does carry the optional peer `@types/react` >=18, so the statement itself is true. The same mild effect occurs where a note names another package's class, for example ChildProcessSubagentRunner in agent-core entry 2b4fc6c. Those entries name the class explicitly and mislead nobody.


### Covered
All results are at 605c6eeb6 against 0f2928b58, from my own script <scratch>/promo14/version/plan.mjs. No MUST or SHOULD was found.

1. Paths and manifests
- The commit has 129 paths: 85 deleted `.changeset/*.md`, 22 `packages/*/package.json` and 22 `packages/*/CHANGELOG.md`. Nothing else is touched.
- In every SDK manifest the parsed object, key order included, is identical apart from `version`.
- Each CHANGELOG gained exactly one new section, headed with the new version. The older text is unchanged.
- The unchanged lockfile is right. All 135 `specifier: workspace:` importer entries resolve to `link:` paths and none records a workspace package's version. The versioned @robota-sdk entries in it are the pinned registry aliases of the command line, the app and the examples.

2. Notes
- The SDK component read from the manifests has 24 packages.
- All 85 deleted notes name only SDK packages. All 39 remaining notes name none, and their text is unchanged. No note is without front matter or names an unknown package.
- I read the opening of all 39 remaining notes (first 330 characters of each line). They name only agent-cli, agent-local-host and agent-app.

3. Version plan
- I recomputed it independently: highest level per package, then a patch for direct and indirect dependents. All 24 versions match both the manifests and the expected list. agent-organization 3.2.1 and agent-roundtable 3.4.1 are unchanged, and no package crosses a major.
- Public registry: for all 22 packages the 'from' version is `latest`, the new version is not in `versions`, and `npm view name@new` answers E404. The two unchanged packages are `latest` at their current versions.

4. Levels of the five patch packages
- I read every note naming them and the non-test diff since each package's last release tag.
- agent-roundtable-acp, agent-session-analytics and agent-telemetry-otel: no shipped source change, only `workspace:^` to `workspace:*` and, in some, test scripts.
- agent-ui-web: an internal formatter file, the empty-state text, the token grouping, comments and an optional `@types/react` peer. Its index is unchanged and it has no new option or export.
- product-config: README and docs text, plus a dev dependency.
- None of the five re-exports a sibling package, so PATCH is right for all of them.
- For the 17 minor packages I diffed the index entry files since the release tag. The added and removed exports I saw are described by notes.
- agent-roundtable changed only tests and a test harness since its tag. agent-organization changed only a docs README, test scripts and dev dependencies since its version commit.
- Both level pull requests were read through their diffs. #5799 changed only level lines, CONTRIBUTING.md and one sentence of the release skill. #5794 changed five levels, the skill, two guide pages and one comment. The skill now points to the rule in CONTRIBUTING.md instead of repeating it.
- The only SDK source change in the range is a doc comment in agent-framework config-types.ts, so no SDK note is missing for these eleven pull requests.

5. Changelogs
- By script, every note's text appears exactly once in the section of each package it names, under the heading of its level, and in no package it does not name. There is no duplicate heading and no tracker id.
- I read all 22 new sections whole, apart from the 'Updated dependencies' lines of the 17 minor packages.

6. Siblings
- In all 24 manifests every sibling dependency is `workspace:*` and points at a member of the SDK component.
- No sibling is named under peers, peer meta, optionals or bundled dependencies. A few devDependencies use `workspace:^`, which is outside the rule.

### Not covered
- I did not run the version command, a build, an install, a test suite or the release check, and I did not inspect packed tarballs. That packing writes exact sibling versions was not proven here.
- The truth of the notes against code was checked only for the five patch packages. For the 17 minor packages I compared entry-file exports with the notes and read the text. I did not re-prove each described behaviour, nor every option added to an interface outside the entry files.
- Whether every SDK source change before e26523593 has a note was not checked commit by commit. The earlier reads cover that span.
- The nine other pull requests in the range (command line, app, publishing workflow, lint, example) were looked at only for whether they change SDK packages or notes. For the 39 pending notes I did not check truth or level.
- Trusted-publisher registration was not checked.

## publish-path-final

- **PUBPATH-1** [NIT] (-) .agents/skills/release/SKILL.md:42: Step 4 tells the operator to rerun the failed job. It does not say to wait until npm serves the versions the stopped run uploaded, nor that every rerun asks for the npm-publish approval again.
  - evidence: publish-tarballs.mjs:19 and :30 decide `pkg.exists` from the registry's metadata when the rerun starts. If a version uploaded minutes earlier is not visible yet, line 40 sends it again. npm refuses it, and the stop at the first failure (release-set.mjs:141) ends the rerun before the missing packages. No bytes are replaced and no version number is lost; one approval and one attempt are wasted. The owner's recovery notes (npm-publish-recovery.md, mode 1) record this case with E403/E409. Smallest correction: one clause in step 4: 'once npm serves every version the stopped run uploaded; the rerun asks for approval again'.

- **PUBPATH-2** [NIT] (-) .agents/skills/release/SKILL.md:48: 'What a stopped run uploaded names only versions that are already on npm' relies on npm's exit code, not on the registry serving the version. If npm accepts a version but does not serve it, that version may need a new number, and so do all its dependents. The skill does not name the dependents.
  - evidence: publish-tarballs.mjs:34-52 starts the next wave when `npm publish` exits 0. Visibility is confirmed only after all waves (generate-integrity-manifest.mjs:44). The owner's notes record one version reported as published and then not served for about 53 minutes, while a second upload was refused. This is the only failure after the first upload I found that can force new numbers. The cause is at npm, it cleared by itself that time, and the skill does say to give such a version the next number (line 50). I rate it NIT rather than SHOULD because the repository cannot prevent it, and because the version command gives every exact-sibling dependent a new version by itself. Optional correction: add 'and its dependents' to the last sentence of step 4.

- **PUBPATH-3** [NIT] (-) .github/workflows/publish.yml:198: The restore step accepts an empty string for every key. An empty or malformed PRODUCT_CONFIG_SHA256 would be refused only after all packages are uploaded.
  - evidence: I ran the step's own script. An empty PRODUCT_PACKAGE_SCOPE passes with status 0 and 8 lines, and the predicate at line 198 treats every key the same. An empty scope, repository URL or registry is refused by publish-packages.sh:21-31 before any upload. PRODUCT_CONFIG_SHA256 is first read at generate-integrity-manifest.mjs:19 and :29, after publish-tarballs.mjs has uploaded everything. The normal path cannot reach this, because publish.yml:123 validates the digest in preparation. It takes a subverted artifact, which could do worse. No repair is needed for this release.


### Covered
Result: no MUST and no SHOULD in this slice.

I read whole at 605c6eeb6: publish.yml, all eight non-test files in scripts/publish, SKILL.md, workspace-packages.mjs, version.mjs, and the Publishing section of content/development/README.md. I also read the range diff of the test files and the diff of publish.yml, publish-packages.sh and the other release workflows against c9dec4e87.

**1. Retained bytes**
- **Preparation:** the integrity is recorded at release-set.mjs:24. retainRelease reads each file once, compares it, and writes that same buffer (79-82), so there is no gap there.
- **Upload job:** the bytes are compared at release-set.mjs:102-104, and npm later reads the same path again (publish-tarballs.mjs:40). So the file is re-read after its comparison. No package code runs in that job in between: it is a bare checkout, the scripts use Node built-ins only, and in the npm source I read lifecycle scripts run only for directory specs. After upload, the registry's integrity is compared again with the retained bytes (confirm-registry-publication.mjs:28) and in the lock (generate-integrity-manifest.mjs:75).
- **Where the list comes from:** release.json travels in the same artifact as the tarballs. The artifact is selected by the id that this run's prepare job output (publish.yml:41, 178). publication.json is bound to the commit, tag and component (190).
- **The remaining limit:** if a detached process rewrote a tarball and the list before the artifact upload, no later step compares the bytes with an independent source. The member names, versions and sibling rule must still hold, and versions already on npm must match. The approval shows only names and versions, and the provenance would name the right commit for wrong bytes. An attacker needs code running in the prepare job: a third-party install or build script, or a package published under this scope. That is the limit the merged change already states.

**2. The eight keys**
I ran the step's exact script with 21 inputs.
- **Refused, with nothing written:** lower-case key, unknown key, `__proto__`, `constructor`, nested object, array, number, null document, array document, bad JSON, byte-order mark, empty file.
- **Duplicate key:** JSON.parse keeps the last value, and that value is the one checked.
- **Accepted as one plain line:** a leading `-`, `$()` and backticks, `<<EOF`, 3 MB of text, NUL, U+2028, vertical tab. No shell evaluates them; the heredoc is quoted, and JSON.parse of the Node from .nvmrc does the parsing.
- **Where each key is used:**
  - PRODUCT_PACKAGE_SCOPE: publish-packages.sh:21, publish-tarballs.mjs:7, manifest script:20
  - PROJECT_REPOSITORY_URL: publish-packages.sh:22, only as a required value
  - PROJECT_NPM_REGISTRY_URL: publish-packages.sh:23, publish-tarballs.mjs:6, manifest script:16
  - PROJECT_PACKAGE_ACCESS: publish-packages.sh:32, publish-tarballs.mjs:41
  - PRODUCT_CONFIG_SHA256, RELEASE_TAG, RELEASE_SOURCE_COMMIT: manifest script:17-19
  - RELEASE_COMPONENT: publish-packages.sh:52, publish-tarballs.mjs:11, manifest script:22
- **Read from elsewhere:** RELEASE_INTEGRITY_MANIFEST and RELEASE_INSTALL_LOCK come from the step's own env (204-205). RUNNER_TEMP, PATH, HOME and the identity-token request variables come from the runner.

**3. Probe environment**
- HOME is the runner user's home. No registry-url is given to setup-node, so by reading it writes no .npmrc, and checkout does not persist credentials (49).
- The identity token travels as ACTIONS_ID_TOKEN_REQUEST_URL and ACTIONS_ID_TOKEN_REQUEST_TOKEN. The prepare job has no id-token permission, and the probes get only PATH and HOME.
- The probe's working directory is an unpacked package in a separate scratch directory under the temporary directory, not the workspace or the packed directory. It runs as the same user, so this is defence in depth, not confinement.

**4. Earlier confirmations still hold**
- Permissions: 23-24, 43-44, 164-167, 228-230. id-token: write only in `publish`, behind `environment: npm-publish` (161, 166).
- Tag, dispatched commit and main bound at 61-74, before the install at 83. Main is checked again after the approval at 186.
- No workflow expression in any run line.
- Workflow file, job name and environment equal those at c9dec4e87.
- Waves, four at a time, stop at the first failure: publish-tarballs.mjs:34-35, release-set.mjs:141.
- Different bytes for an existing version are refused: publish-tarballs.mjs:26.
- `latest` moves only through each package's own publish (40).
- An sdk- tag starts neither the native nor the desktop workflow, and the image and Feature workflows skip runs titled 'Publish SDK to npm'.

**5. The skill for this release**
- The tag, the dispatch, the release check and `env $(grep ...)` agree with the scripts' real arguments and with the unquoted form of workflow.env.
- The operator compares 22 names and versions printed by preparation, plus agent-roundtable@3.4.1 as the one published sibling loaded. agent-organization and agent-roundtable are not uploaded.
- Waves computed with the real function: 5, 6, 5, 3 and 3.
  - Wave 1: core, keyring, os, remote-pairing, product-config
  - Wave 2: interface, mcp, plugin, provider, roundtable-acp, tools
  - Wave 3: executor, session-analytics, session, telemetry-otel, transport
  - Wave 4: framework, roundtable-robota, ui-web
  - Wave 5: product, subagent-runner, ui-terminal
- agent-roundtable-acp@0.1.1 is in wave 2. If its trusted publisher is missing, the run stops with up to ten packages live. The skill now says what a person in `_npmUser` means and what the owner runs (66-69). Settle that before the tag.
- Main is frozen from the tag until the publish run ends (84).

**6. Never run on a hosted runner in this form**
- **Tag binding, registry read, and load check with a published sibling:** a failure leaves nothing on npm. Rerun the job, or fix main and tag its new commit; the version numbers stay.
- **Restore step with eight keys:** a failure leaves nothing on npm. Rerun the failed job if main has not moved.
- **Upload in waves:** a failure can leave some packages, each naming only versions npm accepted. Rerun the failed job from the retained tarballs, or tag the new main if it moved; the numbers stay. The only exception found is PUBPATH-2.
- **Confirmation, lock and attestation:** a failure leaves all packages on npm. Rerun the failed job. If main has moved by then, a new run uploads nothing and writes no receipt, so keep main frozen until the receipt exists.
- **Receipt job:** a failure leaves all packages on npm. Rerun only that job; it does not depend on main.

### Not covered
- No test suite, build, install or workflow run was executed. The release check itself was not run with the reduced probe environment on the real packages.
- I did not query the npm registry in this slice. Published versions come from the manifests and the earlier reads.
- Whether @robota-sdk/agent-roundtable-acp has a trusted publisher registered cannot be read without the owner's npm login.
- GitHub settings were not inspected: the approval and main-only rule of the npm-publish environment, tag rulesets, the PRODUCT_BUILD_ENV variable, and the GitHub CLI version on the runner (the receipt job needs 2.102 or newer).
- I read npm's tarball and identity behaviour in the installed npm 11.19.0 source, not in the pinned 11.20.0.
- How the hosted runner handles a NUL character in its environment file, and the contents of the runner's home directory, come from reading and general knowledge, not from observation.
- I read the publishing test files as their range diff, not from first line to last. I did not check how long preparation takes against its 20-minute bound.
- The source changes of the other nine pull requests and the text of the generated changelogs belong to other slices.

## server-modes-on-windows

- **stdio-1** [NIT] (-) packages/agent-cli/src/modes/unread-pipe.ts:65: The process ends itself after the `exit` listeners registered so far, not after all of them. A listener added while the last stderr line is awaited (up to five seconds) is skipped on Windows. The doc says it ends 'once the listeners of `exit` have run' and to 'call it last before that exit'.
  - evidence: `leaveUnreadPipesAtExit()` runs at mcp-stdio-output.ts:107 and :137. After it comes a wait of up to 5 s: cli-entry.ts:32 for a failed run, exitAfterFlush at mcp-stdio-output.ts:138 for a normal close. A session that was left may still run in that window. The registry in agent-core/src/utils/process-exit-removals.ts removes its `exit` listener when its list empties and adds it again on the next entry (startListening/stopListening), so it can land after the terminating listener. Worst case is a scratch directory left behind, which that file says the next start's sweep removes (on Windows no child groups are registered there). No session save or lock depends on this: the shutdown and scope.close() are awaited before it, the session claim is released in the `finally` of shutdownSession, and listeners registered earlier do run. Smallest correction: install the listener immediately before process.exit, or say 'the listeners registered before this one'.

- **stdio-2** [NIT] (-) packages/agent-cli/src/modes/mcp-stdio-output.ts:71: Nothing bounds the frames queued for a client that keeps sending requests and never reads. In `mcp serve` each pending answer also keeps an `error` and a `drain` listener on the protocol stream, which is the source of the too-many-listeners warning. On Windows this queue is new; elsewhere it existed before this range.
  - evidence: The MCP server library's StdioServerTransport.send (installed 2.4.0, dist/stdio.mjs:101-128) does `once('error')` per send, and `once('drain')` when write() returns false. Both go only at drain or error. The bridge in agent-transport/src/node/stdio-carrier.ts keeps reading stdin whatever the output's state, and there is no delivery budget in the mcp or acp transport. Growth is therefore one frame plus two listeners per request the client itself sends without reading; everything is released on drain, on error or at exit. `acp` waits on the write callback (acp-transport.ts outputSink) and adds no listener per write, but its queue is also unbounded. Not rated SHOULD: only the launching client can drive it, by its own requests, and on other platforms it was the behaviour at e26523593. If repaired, stop reading requests while the output needs a drain, in the transport.

- **stdio-3** [NIT] (-) .changeset/server-modes-end-when-their-client-goes.md:8: The changed failure exit applies to every failing run of the command line, but the pending note describes it only for `acp` and `mcp serve`.
  - evidence: cli-entry.ts:29-35 replaces process.exit(1) with exitAfterFlush(1, [stderr], ...) for every error that reaches it, except in a subagent worker. On macOS and Linux an ordinary command that fails with a full, unread stderr pipe now stays up to 5 s longer, then exits 1 and silently drops the rest (`onLeft: () => undefined`). When stderr has nothing queued it exits at once. On Windows an ordinary command still uses the blocking write, so no bound applies there. The only place that states this is the doc of `leaveTimer` in startup/cli-options-types.ts, which a user does not read. One sentence in the note is enough; the command line is not released now.

- **stdio-4** [NIT] (-) packages/agent-cli/docs/SPEC.md:577: The SPEC paragraph on a client that keeps its pipes open unread excepts only the compiled binary. A crash of the process under Node takes another way out that this change does not cover.
  - evidence: cli-crash-policy.ts rethrows from the `uncaughtException` handler, so Node prints the error natively and ends without an `exit` event, as that file and process-exit-removals.ts say. The listener of leaveUnreadPipesAtExit then never runs, and by the reason unread-pipe.ts itself gives (the native library's unload flushes both streams), such an end can wait for the reader on Windows. Ordinary Node process warnings are covered: they go through console.error to process.stderr. Read from the code, not measured on Windows. A clause limiting the promise to the closes and failures the mode handles would make it exact.


### Covered
Read with git objects at 605c6eeb6. No MUST or SHOULD finding.

READ WHOLE: modes/unread-pipe.ts, mcp-stdio-output.ts, session-shutdown.ts, acp-mode.ts, mcp-serve-mode.ts, cli-entry.ts, terminal-output/for-program.ts, bootstrap-diagnostics.ts, cli-crash-policy.ts, startup/run-scope.ts; the tests unread-pipe, stdio-modes-lose-their-reader, mcp-stdio-output, server-modes-leave-a-held-hook and the helper held-shutdown-cli.ts; the pending note. READ IN PART: the exit and flush half of print-mode.ts, the protocol-mode parts of cli-core.ts, the diffs of the acp-mode, mcp-serve-mode, session-shutdown and print-mode-exit-flush tests, the acp and mcp serve sections of SPEC.md. Also the mcp/acp transports, the stdio carrier, agent-core's process-exit registry, the MCP server library's stdio transport and Node 22's own sources for stdout setup and warnings.

1. WRITE.
- Node internals touched: own `_write`/`_writev` and `_handle.setBlocking`. Presence of `_write` and `setBlocking` is checked first; otherwise the old blocking write stays, which is correct. 'finds in this Node what it takes away' fails on Windows when they are gone.
- Order: one Writable serialises frames in both runtimes. The other runtime's path loops on short writes; in Node the socket handle completes a frame larger than the pipe buffer. No interleaving.
- Memory: no bound (stdio-2).
- Exit: five seconds, then queued frames are dropped with a line. What is already in the pipe stays readable. The SPEC says the same.

2. EXIT ON WINDOWS.
- Installed only by exitProtocolMode and leaveFailedProtocolMode (`acp`, `mcp serve` including its HTTP variants), never for other modes. It passes the code of the `exit` event (0 or 1).
- Product `exit` listeners found: agent-core's removal registry, the logger's exit flush, the headers-helper kill, the workspace move (interactive only), the subagent worker's claim release. Those registered before it run; for later ones see stdio-1.
- Session shutdown and scope.close() are awaited first and scope.close() never rejects, so neither a save nor the first failure is lost beyond what a plain process.exit loses. The claim is released in a `finally`, so termination adds no new stale lock on this path.

3. ENDINGS (exit code; stderr).
- stdin closed: 0; silent.
- Reading end closed while served, or while leaving: 0; silent.
- Client stops reading, then closes stdin: 0; 'left output its client had not read after 5 seconds'. That line is lost if stderr is unread too.
- EIO/ENOSPC while serving: 1; the error's message. If the carrier's close settles first: 1; 'could not hand over its last output: ...'. Same code, two wordings.
- EIO while leaving: 1; 'could not hand over its last output: ...'.
- Carrier failure: 1; the first reason. Later failures are lines.
- A leaving step or the shutdown fails after a normal close: 1; its reason.
- A hook outlasts the client: 0; 'left session ... before its shutdown had finished'.
- SIGINT/SIGTERM: as a normal close, 0. A second signal has no mode handler any more.
These agree with the SPEC and the note; no row has two readings of the exit code.

4. ORDINARY FAILING RUNS: see stdio-3. A stderr already closed still ends with 1.

5. TESTS.
- No case is Windows-only. Three were un-skipped: 'hands over what it has written', 'leaves a client that keeps the pipe', 'exits the same when the client no longer takes that'.
- New end-to-end cases follow the child's IPC messages, the hook's beacon, and 'exit'/'close'. Unit cases follow callbacks, returned promises and a held timer. None waits a duration; I found none that passes with its behaviour absent on the platform it is about.
- Listener warning: source and growth in stdio-2.

### Not covered
Nothing was run: no suite, no build, no Windows host, no compiled binary. The Windows behaviour (an asynchronous write that does not hold the exit, the native library's flush at unload, self-termination with the given code, the bytes left in the pipe, the error codes of a closed reader) was judged from the source and the author's notes, not measured by me. libuv's Windows pipe code and the other runtime's stream internals were not read. How the next start treats a lock left by a killed process was not traced through agent-local-host or the session store: a plain process.exit would leave the same state here, so the diff does not change it. I read the workspace sources of the transports, not the published versions the command line pins. The rest of the range (other pull requests, the version commit, SDK versions, the registry) is outside this slice.

## secret-entry-and-trust

- **hidden-1** [NIT] (-) packages/agent-cli/src/startup/hidden-prompt.ts:118: If a terminal refuses raw mode when the question starts, the prompt cancels correctly but then resumes the input, leaving stdin flowing with no reader.
  - evidence: Node's tty ReadStream.setRawMode emits 'error' synchronously when the handle returns an error. followInput (line 111) is already listening, so finish() runs inside line 118: it cancels, removes the listeners and pauses. Control then returns to line 119, input.resume(). I ran the 605c6eeb6 source with an input whose setRawMode emits an error: result `HiddenPromptCancelledError`, `readableFlowing === true`. In every other event order I ran, it was false. The requireTty path does not have this, because its `finally` pauses last. Consequence: only in the narrow window where the terminal is lost between start and raw mode, stdin stays resumed and what arrives is dropped. No secret is accepted or printed. Before this range the same error was unhandled and crashed. Smallest correction: skip resume once settled. The planned move of the terminal path onto SecretLineReader would also remove it.

- **trust-1** [NIT] (-) apps/agent-app/electron/main.ts:485: Three texts outside the trust question still show the chosen folder's exact path or name: the Open Recent labels, the 'That folder no longer exists' detail, and the window title.
  - evidence: main.ts:485 `label: folder`, main.ts:739 `detail: folder`, and sidecar.ts:160 windowTitle (used at main.ts:718 and 815) use the path the person picked in the native dialog, not the CLI's `folder`. None of them asks for trust, all of them predate this range, and any untrusted folder opened from the menu is then asked about under its written-out name. This does not block the release. It is recorded because the slice asks for every place where the exact path is shown to a person.


### Covered
Zero MUST, zero SHOULD. Everything was read at 605c6eeb6 with git objects.

**Files read whole:** hidden-prompt.ts, secret-terminal.ts, workspace-trust-command.ts, interactive-trust-prompt.ts, desktop-host.ts, desktop-trust-root.ts, sidecar-trust.mjs and .d.mts, hidden-prompt.test.ts. In sidecar.ts I read everything up to the response policy, which includes all the trust code. In main.ts I read every folder/workspace/trust use plus the CLI run, trust, IPC and secure-admission blocks. I also read the diffs of their tests, the guide paragraph and the pending notes.

**1. Secret entry**
- I transpiled the released source unchanged (only import suffixes rewritten, and a stub for the output stream) and drove `promptHiddenLine` through nine event orders, each as a terminal and as a pipe:
  - data then end
  - end then close
  - error, close, error
  - close then error
  - end then error
  - an empty end
  - Ctrl-D followed by more data
  - Enter followed by an error
  - several lines in one chunk
- Each order gave exactly one outcome. At a terminal only Enter answers; Ctrl-D, end, close and error cancel. From a pipe, end is a complete answer, and close or error before it cancels.
- Raw mode is switched on then off every time, and the input ends paused.
- No data, end or close listener remains. When the input has gone, one shared error listener stays on purpose, so a late error does not crash. After an Enter or Ctrl-D on a live input that listener is not added, as before; the input is paused then.
- A second question on an ended input is refused (code and test).
- The output receives only the prompt and a line break. The typed value lives no longer than before.
- Callers of the form without a required terminal: only `mcp login`. For the client secret, a cancel or an empty value prints 'No client secret was read.' and exits 1. For the pasted redirect, a cancel becomes the sign-in failure reason `cancelled` and exits 1. `desk pair` and the Windows console path pass requireTty, so they use the other reader.

**2. Shown name versus exact path in the app**
- Shown name (`question.folder`): only the native dialog (main.ts:337) and the page through IPC (main.ts:982, then App.tsx:168). It is never used as a path, compared, or passed to the CLI.
- Exact path (`workspace`):
  - approval: main.ts:319-320 through approveAskedTrust
  - containment checks: main.ts:304, 330, 332
  - prepareRestrictedRoot: main.ts:306
  - retainRestrictedRoot: main.ts:352
  - the restricted-hold root: main.ts:361, compared at 280
- The exact path is not in the trust question and is not sent to the page. The CLI receives the open folder as its working directory, never as an argument.
- The JSON carries `folder` and `workspace` in every state. The app's parser requires both and its type has neither as optional. The desktop controller requires both for a question. The GUI script's type declares both. All agree.
- The branch for an askable status without `folder` is gone: main.ts:302 returns before the Restricted-only path. A status lacking either name is no status, and the daemon start then gives its reason.

**3. One routine**
- `nameForTerminal` in terminal-output/for-person.ts is the only function that writes a name out.
- Trust callers: `trustStatusJson`, `printAccess`, the grant question, `trustQuestionFor`, `askToTrustWorkspace`, the headless refusal, and the source rows of the preview.
- The JSON and the plain text apply it to the same `accessPath(access)`. The plain text also passes the terminal sanitizer, which I read as having nothing left to remove from a written-out name. The one difference is that when no display path is known, the JSON names the current directory and the text prints no Workspace line.

**4. What CI holds**
- run-e2e.mjs is run by no workflow; the workflows call only the packaged and bundled app scripts.
- Unit cases hold:
  - the CLI JSON in an askable and a non-askable state, for a name with a right-to-left override
  - the app parser in both states and when a name is missing
  - approval of the exact path through `approveAskedTrust`
  - the development script's text
- Only the end-to-end script holds that main.ts sends the written-out name to the page and grants the exact root through the real CLI. The native dialog text (main.ts:337) and the restricted-root calls (306, 352) are held by reading only.

**5. Pending notes**
- `a-hidden-line-needs-enter`, `desktop-trust-question-readable-folder` and the trust paragraphs of `errors-reach-the-terminal-sanitized` are true against the code.
- Each names only the CLI or the app in its header, and no SDK package in its text. All three stay pending after the version commit.
- The guide paragraph is true.

### Not covered
- No test suite, build or real terminal was run. Raw-mode and event behaviour was checked on simulated streams, plus Node's own setRawMode source.
- Not run: the Electron app, its end-to-end script and the native dialog.
- The parts of `errors-reach-the-terminal-sanitized` that do not concern trust or hidden input were read but not verified sentence by sentence.
- Known, already planned and not reported: at a terminal the hidden prompt still takes escape sequences and Ctrl-U literally, and it decodes each chunk on its own (section 3 of the background brief's follow-ups, heading 'The hidden prompt at a terminal reads through the one reader').
- The version numbers, the manifests, the registry and the other eight pull requests are outside this slice.

## lint-example-and-whole

- **lint-range-1** [NIT] (-) examples/nextjs/components/chat.tsx:43: No CI job holds the lint half of the Next.js example repair; only a hand-run `next build` does.
  - evidence: The repaired failure can still occur. At 605c6eeb6 no entry of ignorePatterns in .eslintrc.cjs matches examples/nextjs (checked with the `ignore` library: all four source files are not ignored). `next build` runs ESLint from the example's directory with useEslintrc, so it finds the root .eslintrc.cjs, where no-constant-condition (eslint:recommended) and consistent-type-imports still apply. The root `lint` script reads only `packages apps`, scripts/ci.mjs:384-387 filters lintDirs to packages/ and apps/, and no workflow builds the example. CI therefore keeps only the typecheck, which would accept `while (true)` and a value import again. No correction is needed for this release.


### Covered
No MUST and no SHOULD in this slice. ACTIONABLE FINDINGS: 0.

1. Lint configuration
- I expanded both pattern sets with the `ignore` library over `git ls-tree` of 605c6eeb6, using old ignorePatterns plus .eslintignore against new ignorePatterns.
- The root `lint` script read 6296 files before and reads 6306 now. No file lost its lint.
- Ten files gained it: packages/agent-roundtable-robota/src/examples/* (8) and packages/agent-roundtable/src/examples/* (2). The old unanchored `examples/` had hidden them.
- A package's own lint, where the ignore file never applied, no longer reads 147 files: tool configuration, scripts, and apps/blog's content.config.ts and plugins/remark-mermaid.mjs. The root lint already ignored all of these.
- Files under apps/*/src that are ignored now (agent-web, docs, blog's content.config.ts and plugins, *.d.ts) were all ignored before.
- The removed override for *.config.* files covered only files that are ignored.
- The real-time assertion entry is in the override for **/*.test.ts, *.test.tsx, *.spec.ts, *.ptytest.ts, *.bintest.ts, *.disttest.ts and **/__tests__/fixtures/**/*.{js,mjs,cjs}. No later override replaces it for an existing file: every ptytest, bintest and disttest file sits under __tests__, and the two .spec.ts files in packages are excluded by name.
- No ignore pattern newly hides a test file from the root lint. The 28 hidden ones (apps/agent-web, apps/docs, scripts directories, one package example) were hidden before.

2. Example
- The `for` loop reads once before the first test and once after each pass, and stops on `done` before decoding. Chunks and order are the same as in the old loop.
- Neither version flushes the decoder or handles a leftover buffer. The route ends every event with a blank line, so nothing is lost.
- The route change is a type-only import.
- Whether anything still lints the example is answered in the NIT.

3. Other changed paths, all read
- .agents/skills/release/SKILL.md, CONTRIBUTING.md, content/guide/{providers,sdk,sessions-and-daemon}.md, packages/agent-cli/docs/SPEC.md.
- packages/agent-framework/src/config/config-types.ts (comment only) and packages/agent-gui-web/scripts/sidecar-trust.d.mts.
- The apps/agent-app diffs (e2e, electron main, sidecar, desktop-trust-root and its test).
- The provider guide's Gemini exception and the 120 second default match the source. `folder` being present in every state matches workspace-trust-command.ts.

4. Provenance and counts
- e26523593..0f2928b58 is eleven merges on the first-parent line with no direct commit. 605c6eeb6 is one commit whose only parent is 0f2928b58, and it touches only .changeset, CHANGELOG.md and package.json files.
- One circumstance count changed: skipIf/runIf went from 587 in 310 files to 586 in 309. That is server-modes-leave-a-held-hook.test.ts losing its platform skip, which is a gain.
- All other circumstance counts are equal.
- Harness lines (.github + scripts/harness): 6019 to 6024.
- .github + scripts/harness + scripts/publish, all files / without test files: c9dec4e87 7565 / 6716; e26523593 7202 / 6384; 605c6eeb6 7226 / 6400. The total is still below main.

5. Text rules
- Over the 1389 added lines there are no tracker ids, review or stage labels, Korean text or history words in code comments. The vendor-name hits are environment variable names, the CI host and the supported provider Gemini.
- In the 22 generated CHANGELOG sections there are no tracker ids or pull request numbers. Control: 35 old ones match elsewhere in the changelogs.
- Commit messages carry none either.

6. Leftovers at 605c6eeb6
- No hits: versions.json, .eslintignore, normalizeTimeoutMs, release-consistency.
- RELEASE_VERSION appears only as PROJECT_RELEASE_VERSION, the installer's setting.
- "one set" appears only as ordinary prose.
- 5.0.0 outside changelogs appears only in third-party ranges in package.json and one lockfile.
- takeFormat is at packages/agent-cli/src/user-local-direct-command.ts:13 and :42, as intended.

7. Hosted platform
- The only change between c9dec4e87 and 605c6eeb6 in the platform apps and packages I diffed is a desk test, so only SDK refusals matter.
- I listed every requireTimerLimit caller in packages and compared them with what the platform passes.
- agent-runtime: provider timeout 60000 twice; MCP 10000, 15000 and 10000.
- agent-server builds through createProviderFromConfig, which reads a timeout into range instead of refusing it.
- agent-platform-robota: MCP 10000 and 30000.
- personal-agent: MCP timeouts of 15 s to 5 min with default backoff. Its egress helper is given 600000 ms. SessionPool and startRuntimeHost get no idleGraceMs, the refresh lock and the login get no limit, and providers get no timeout.
- agent-platform makes no call to a limited SDK function.
- No value that is 0, negative, fractional or above 2147483647 reaches a refusing option, so nothing newly throws at start.

### Not covered
- I read none of these in depth, because the other four reviewers have them: the version numbers and release-note levels, scripts/publish and publish.yml, the command line's stdio server modes, and secret entry and the trust question.
- I did not run ESLint, `next build`, any test, or a registry query. The ignore expansion uses the matching library, not ESLint itself.
- The platform check was made by reading constants and call sites. Values an operator sets in deployed environments were not seen; a provider timeout set there would be normalized, not refused.
- In the full range c9dec4e87..e26523593 I read only the timer-limit refusals and their callers, plus the pending release notes. The earlier reads cover the rest.
