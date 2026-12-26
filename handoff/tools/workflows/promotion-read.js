export const meta = {
  name: 'release-third-read',
  description: 'Last read before the SDK release: what merged after the second read (eleven pull requests) and the version commit, by slice, each blocking finding put to a reader that tries to refute it; and the release check once on the release head',
  phases: [
    { title: 'Check', detail: 'release:check once on the release head, in a generated product workspace', model: 'opus' },
    { title: 'Review', detail: 'five readers of e26523593..605c6eeb6', model: 'opus' },
    { title: 'Verify', detail: 'one adversarial verifier per reviewer with a blocking finding', model: 'opus' },
  ],
}

const ROOT = '<repo>'
const N = 'handoff/tools'
const S = '<scratch>'
const A = 'e26523593', D = '0f2928b58', B = '605c6eeb6'

const CHECK = `
You run ONE prerequisite check of a release and report it. Nothing is published, tagged or dispatched; no \`npm publish\`, no \`gh workflow run\`, no \`docker\`, no \`ssh\`.

The repository is at ${ROOT} (woojubb/robota). Do NOT change that checkout. The release head is the commit \`${B}\` (branch \`release/sdk-packages-name-exact-siblings\`): \`develop\` plus one commit that the version command made. Export it into a copy under ${S}/release-sdk/head-check/ (\`git -C ${ROOT} archive ${B} | tar -x -C <copy>\`, then \`git init\` and one commit there, because the tools need a repository), install what the check needs (this machine has the \`worktree-deps\` tool: ~/.local/share/worktree-deps/AGENT-WORKFLOW.md; an earlier rehearsal installed a copy with \`~/.local/bin/worktree-deps install --at <copy> $(cat ${S}/rehearsal/install-packages.txt)\`), and then follow \`.agents/skills/release/SKILL.md\` AT THAT COMMIT for the prerequisite "on the release branch head \`pnpm release:check\` in a generated product workspace": use the commands the skill gives, exactly. Where the skill fetches the product configuration from GitHub, use the file an earlier rehearsal used instead (${N}/remainder-results/rehearsal.md says where its product.env came from; ${S}/rehearsal/ holds that run's files) and say so.

Run it ONCE, in the foreground, with \`--pack-dir\` pointing at an empty directory under your copy. Report: the exit code and duration; the last 40 lines of the output; the list of packages it would upload with their versions; and compare that list, by script, with the plan: agent-core 3.7.0, agent-executor 3.3.0, agent-framework 3.8.0, agent-interface 3.7.0, agent-keyring 3.3.0, agent-mcp 3.4.0, agent-os 3.5.0, agent-plugin 3.4.0, agent-product 4.1.0, agent-provider 3.6.0, agent-remote-pairing 3.4.0, agent-roundtable-acp 0.1.1, agent-roundtable-robota 3.5.0, agent-session 3.7.0, agent-session-analytics 3.3.1, agent-subagent-runner 3.4.0, agent-telemetry-otel 3.3.1, agent-tools 3.4.0, agent-transport 4.3.0, agent-ui-terminal 3.5.0, agent-ui-web 3.5.3, product-config 3.2.3 (22 packages). Then, from the packed tarballs it kept: for each, read \`package.json\` inside the tarball and report every \`@robota-sdk/\` dependency with its specifier; each must be an exact version equal to that sibling's own version in this release or, for a sibling that is not uploaded, its version on the registry (\`agent-roundtable\` 3.4.1, \`agent-organization\` 3.2.1). Report any \`workspace:\` specifier, range, peer or optional that names the scope.
Also report every place where the skill's commands did not work as written. If the check fails, do not repair anything: report the failure with the exact output.
`
const CHECKED = {
  type: 'object',
  properties: {
    exitCode: { type: 'integer' },
    duration: { type: 'string' },
    outputTail: { type: 'string' },
    wouldUpload: { type: 'string' },
    planMatches: { type: 'boolean' },
    planDifferences: { type: 'string' },
    siblingSpecifiers: { type: 'string', description: 'per tarball, the sibling dependencies and specifiers; and anything that is not an exact version' },
    skillProblems: { type: 'string' },
    notes: { type: 'string' },
  },
  required: ['exitCode', 'duration', 'outputTail', 'wouldUpload', 'planMatches', 'planDifferences', 'siblingSpecifiers', 'skillProblems', 'notes'],
}

const COMMON = `
You are one reviewer of the LAST read before an irreversible release, in the repository at ${ROOT} (woojubb/robota). Read with git objects only (\`git show ${B}:<path>\`, \`git diff\`), never the working files, and never change the checkout. Three commits matter: \`${A}\` (everything up to it was read together twice before, by slice, with every blocking finding repaired), \`${D}\` (the tip of \`develop\`) and \`${B}\` (the release head: \`${D}\` plus ONE commit made by the repository's version command). Your subject is \`git diff ${A} ${B}\`: eleven merged pull requests (\`git log --first-parent --format='%h %s' ${A}..${D}\`), each reviewed alone with zero actionable findings, and the version commit. The release publishes 22 SDK packages to the public registry; the command line's source in this range is NOT released by it (the command line pins published SDK versions and has its own release later), but it reaches \`main\`.
Background: ${N}/remainder-briefs/before-the-release.md, found-while-repairing.md, review-repairs.md (section C), independent-versions.md; the earlier reads are ${N}/remainder-results/promotion-review-12.md and promotion-review-13.md.

Hard limits: read only; scratch files under ${S}/promo14/<your-label>/ only. No \`gh\`, no GitHub API, no test suites, builds or installs, no \`docker\`, no \`ssh\`, no \`npm publish\`. Reading the PUBLIC registry with \`npm view <name>@<version> --json --registry=https://registry.npmjs.org/\` is allowed where your slice says so. A short read-only node script (a pure function copied out of the source, the TypeScript parser from ${ROOT}/node_modules/typescript) is fine. Use \`command grep\`; \`git grep -E\` has no \\b here, use \`git grep -P\` and prove an empty result with a positive control.

Standard: one place decides a fact; no second implementation beside an existing one; no legacy compatibility or shim. A test's result changes only when the code under test changes (an event, a returned promise, a clock or seam the test controls). Repository text is English, without tracker ids in code, tests, file names and commit messages, names no other vendor's product; a comment says what holds now; a sentence about a whole kind that the code does not bear out is a finding. Severity: MUST — wrong behaviour, a broken contract, a security problem, a release that could publish an incoherent, unloadable or unintended set or a wrong version number, a lost assertion. SHOULD — a real problem worth repairing before main. NIT — everything else. Report only what you verified at ${B}, with file:line and evidence; say what you read (covered) and what you did not (notCovered).
`
const FINDINGS = {
  type: 'object',
  properties: {
    findings: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          severity: { type: 'string', enum: ['MUST', 'SHOULD', 'NIT'] },
          file: { type: 'string' },
          line: { type: 'integer' },
          summary: { type: 'string' },
          evidence: { type: 'string' },
        },
        required: ['id', 'severity', 'file', 'summary', 'evidence'],
      },
    },
    covered: { type: 'string' },
    notCovered: { type: 'string' },
  },
  required: ['findings', 'covered', 'notCovered'],
}
const VERDICTS = {
  type: 'object',
  properties: {
    verdicts: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          verdict: { type: 'string', enum: ['CONFIRMED', 'REFUTED', 'DOWNGRADE_TO_NIT', 'UNPROVABLE'] },
          reason: { type: 'string' },
        },
        required: ['id', 'verdict', 'reason'],
      },
    },
  },
  required: ['verdicts'],
}

const SLICES = [
  {
    key: 'versions-and-changelogs',
    prompt: `${COMMON}
YOUR SLICE: the version commit (\`git diff ${D} ${B}\`) and the two pull requests that set the levels it used (\`git log --first-parent --grep='at their level\\|at its level' ${A}..${D}\`), with \`CONTRIBUTING.md\` ("Changesets").
1. The commit touches only what a version command may touch: by script, classify every path of \`git diff --name-status ${D} ${B}\` (deleted \`.changeset/*.md\`, \`packages/*/package.json\`, \`packages/*/CHANGELOG.md\`); anything else is a finding. In each changed \`package.json\` ONLY the \`version\` field changed (compare the parsed objects at both commits). The lockfile did not change: is that right (do the importers record a workspace package's version)? \`git show ${B}:pnpm-lock.yaml | command grep -n -c 'workspace:'\` and read how siblings are recorded.
2. The deleted notes are exactly those that name ONLY packages of the SDK component, and the 39 notes that remain (\`git ls-tree --name-only ${B} .changeset/\`) name no SDK package at all: prove both by script over the front matter at ${D} (the SDK component is every public package under \`packages/\` except \`@robota-sdk/agent-cli\`: read the manifests). A remaining note that names an SDK package, or a deleted one that names the command line, a private package or an app, is a MUST (a note would be lost or applied twice).
3. Recompute the plan independently from ${D}: highest level per package over the 85 notes, then a patch for every package that depends (through \`dependencies\`, direct or indirect) on a package that moves, and compare with the versions at ${B}: agent-core 3.7.0, agent-executor 3.3.0, agent-framework 3.8.0, agent-interface 3.7.0, agent-keyring 3.3.0, agent-mcp 3.4.0, agent-os 3.5.0, agent-plugin 3.4.0, agent-product 4.1.0, agent-provider 3.6.0, agent-remote-pairing 3.4.0, agent-roundtable-acp 0.1.1, agent-roundtable-robota 3.5.0, agent-session 3.7.0, agent-session-analytics 3.3.1, agent-subagent-runner 3.4.0, agent-telemetry-otel 3.3.1, agent-tools 3.4.0, agent-transport 4.3.0, agent-ui-terminal 3.5.0, agent-ui-web 3.5.3, product-config 3.2.3; agent-organization and agent-roundtable unchanged. Every difference is a MUST. For each of the 22, check on the PUBLIC registry that the new version does not exist yet and that the "from" version is what the registry calls \`latest\` (\`npm view\`).
4. The levels: the last pull request raised 43 package levels to minor by the rule now in CONTRIBUTING ("Changesets"). Sample hard: for the five packages that end as a PATCH (agent-roundtable-acp, agent-session-analytics, agent-telemetry-otel, agent-ui-web, product-config) read EVERY note that named them at ${D} and the code change behind it (\`git log -p\` of the package since its last release tag, e.g. \`git tag --list 'sdk-agent-ui-web-v*'\`), and say whether any adds an exported name or option, changes a promise, removes an export or refuses a value: such a one makes the package a minor and the published number wrong (MUST). For packages that end as a minor the number is right whatever the heading.
5. The generated CHANGELOG entries, all 22: each entry is under the heading of its level, nothing is duplicated within one package's new section, nothing carries a tracker id, and the text of a note that names several packages reads sensibly in each (a sentence true only of another package is a NIT, unless it tells the reader to do something wrong). Read agent-core, agent-framework, agent-transport, agent-provider and agent-mcp whole; the others at least their headings and first sentences.
6. \`workspace:*\` between siblings stays in the source manifests (the packing writes exact versions): confirm at ${B} for all 24 by script, and that no manifest of the SDK component names a sibling under peers, peer meta or optionals.`,
  },
  {
    key: 'publish-path-final',
    prompt: `${COMMON}
YOUR SLICE: the publishing path as it will run, whole, at ${B} — \`.github/workflows/publish.yml\`, every file under \`scripts/publish/\`, \`scripts/release/__tests__/release-security.test.mjs\` and \`publish-latest.test.mjs\`, \`.agents/skills/release/SKILL.md\`. Two pull requests changed it in this range (\`git log --first-parent --grep='bytes it checked\\|keys it expects' ${A}..${D}\`); read their diffs, then read the final files whole as an adversary and as the operator who will dispatch it within hours.
1. The retained bytes: \`readTarball\` records an integrity before anything is loaded; \`retainRelease\` compares and writes those same bytes; the upload job compares the retained files with the integrities in the retained list before the first upload. Follow the bytes from the pack to \`npm publish\`: is there any point where a file is read again from disk after its comparison and before its use (a time-of-check to time-of-use gap inside one job)? Where does the retained LIST itself come from in the upload job, and what binds it to the preparation that was checked (the artifact of the same run; the publication record)? If a module loaded by the check rewrote both a tarball and the list, what would still refuse it (the merged change states this limit: a detached process; say whether anything else in the workflow bounds it, e.g. the provenance attestation naming the commit, and what an attacker would need)?
2. The restored publication: the step now takes exactly eight keys by name and refuses another key, a missing key, or a value that is not one line. Read the step's script as a shell program: quoting, the way the JSON is parsed (which tool, which version on the runner), what happens with a key in lower case, a duplicate key, a nested object, a number, an empty string where empty is not allowed, a value starting with \`-\` or containing \`$\`, a very long value, a NUL. Run the step's logic in a scratch script the way the test does and try each. Is every one of the eight keys really read by a later step of that job (find each use), and does any later step read a variable that is NOT among the eight and so comes from elsewhere (name its source)?
3. The probe environment: the load probes get only \`PATH\` and \`HOME\`. What does \`HOME\` point at on the runner and what lies there (an \`.npmrc\`, credentials of \`actions/setup-node\`, the git credential helper's store, the OIDC token is NOT a file but an environment request URL and token: which variables carry it, and are they withheld)? Is the working directory of the probe inside the workspace that holds the tarballs?
4. Everything the earlier reads confirmed still holds after these two changes (name the line for each): permissions per job and \`id-token: write\` only in the uploading job behind the approval environment; the tag \`sdk-<12 hex>\` bound to the dispatched commit and the tip of main before anything is installed, and main checked again after the approval; no workflow expression in a \`run:\` line; the trusted-publishing identity (workflow file name, environment name, job name) equal to the one on \`main\` (\`c9dec4e87\`); waves over the upload list, at most four at a time, stop at the first failure, a rerun refuses a version the registry has with other bytes; nothing moves \`latest\` except the publish of each package.
5. The skill at ${B}, step by step for THIS release, as the operator: the tag command; the dispatch (which inputs); what to compare before approving; what the run prints; what to do after a stop in the second wave; what "main is frozen" covers and until when. One package of this release (\`@robota-sdk/agent-roundtable-acp\`) was last uploaded by a person: does the skill now tell the operator what that means and what must be true before the tag? Any command that does not exist with those arguments is a SHOULD.
6. First run in this form: list what has NEVER run on a hosted runner (the binding step with the new tag form, the registry read in preparation, the load check with a published sibling, the restore step with eight keys, the upload in waves, the receipt with all member versions) and for each say what failure there would leave on the registry (nothing; some packages; all) and how the operator recovers without a second version number. If any failure after the first upload would force new version numbers, that is a SHOULD with the reason.`,
  },
  {
    key: 'server-modes-on-windows',
    prompt: `${COMMON}
YOUR SLICE: the two changes to the command line's stdio server modes — \`git log --first-parent --grep='stops reading its pipe\\|closes its end' ${A}..${D}\` — read as ONE change at ${B}: \`packages/agent-cli/src/modes/\` (\`unread-pipe.ts\`, \`mcp-stdio-output.ts\`, \`session-shutdown.ts\`, \`acp-mode.ts\`, \`mcp-serve-mode.ts\`, \`print-mode.ts\`), \`cli-core.ts\`, \`cli-entry.ts\`, \`terminal-output/for-program.ts\`, their tests, \`docs/SPEC.md\` and the pending note \`.changeset/server-modes-end-when-their-client-goes.md\`. Read the final files whole.
1. The non-waiting write (a Node socket handle's asynchronous write on Windows; \`fs.write\` under the other runtime): which internals does it touch, is their presence checked before use with a fallback that is still correct (the old blocking write), and does a case fail when the internal is gone? Ordering: can two frames be reordered, interleaved or partly written (a short write) — follow one frame larger than the pipe buffer. What bounds the memory of queued frames when a client never reads (the delivery budget of the transport? nothing?)? What happens to queued frames at exit: the SPEC says what a client that reads again gets; is it true?
2. The exit on Windows: a listener registered last on \`exit\` calls the system's process termination through the native library the product already loads, because that library's unload flushes stdout and stderr and waits for the reader. Read exactly when it is installed (only once a server mode serves? for every mode?), what exit code it passes (the one \`process.exit\` was given? a constant?), whether other \`exit\` listeners registered LATER would be skipped (who registers them: temporary-file clean-up, the terminal's raw mode restore, lock release, telemetry flush — search \`process.on('exit'\` and \`process.once('exit'\` across \`packages/agent-cli/src\` and \`packages/agent-local-host/src\`), and whether skipping the runtime's own teardown loses anything a server mode owes (a session record's last save is awaited before exit? a held lock file released by the operating system or left stale?). A lost save or a stale lock that the next start cannot take is a MUST; say how the next start treats a lock left by a terminated process.
3. One predicate for "the reader is gone" (\`readerIsGone\`): it requires both the error code and that the protocol output itself lost a frame to a closed reader. Enumerate the ways each mode can end at ${B} (client closes stdin; client closes its reading end while served; client stops reading; a write fails with EIO; the carrier fails; a leaving step fails; a hook outlasts the client; a signal) and give the exit code and stderr for each from the code; compare with the SPEC sentences and the pending note, sentence by sentence. A row where two readings of the code are possible is a finding with both.
4. The bounded wait for owed answers and for the reason of a failed run applies in \`cli-entry.ts\` to EVERY failing run, not only these modes: what does an ordinary command that fails with a full, unread stderr pipe do now (up to five seconds longer, then?), and is that stated where a user reads it?
5. The tests: which cases run only on Windows, which were un-skipped, and for each new case what it follows (an event, the child's message, the process's exit) — a case that waits a duration or passes when the behaviour is absent is a finding. The author notes a runtime warning about too many listeners with many unanswered requests: find where the listeners accumulate (per pending write an \`error\`/\`drain\` listener?) and say whether it is a leak that grows without bound for a client that does not read (SHOULD) or bounded.`,
  },
  {
    key: 'secret-entry-and-trust',
    prompt: `${COMMON}
YOUR SLICE: three changes — \`git log --first-parent --grep='hidden line\\|trust question\\|trust status JSON' ${A}..${D}\` — in \`packages/agent-cli/src/startup/hidden-prompt.ts\`, \`devices/secret-terminal.ts\`, \`startup/workspace-trust-command.ts\`, \`desktop-host.ts\`, \`apps/agent-app/electron/\` (\`sidecar.ts\`, \`main.ts\`, \`desktop-trust-root.ts\`), \`packages/agent-gui-web/scripts/sidecar-trust.mjs\`, their tests, \`content/guide/sessions-and-daemon.md\` and the pending notes that name them. Read the final files whole at ${B}.
1. Secret entry (\`promptHiddenLine\` without a required terminal, and the shared \`followInput\`/\`inputHasGone\`): at a terminal only a line ended by Enter is an answer; Ctrl-D, the input's end, close and error cancel; from a pipe an input that ends without a line break is a complete answer, one that closes or errors before its end is cancelled. Trace each event order a stream can produce (data then end; end then close; error then close; close without end; data after a cancel; a second question on an ended input) through the final code: exactly one settlement each, no listener left on the stream after it, no unhandled \`error\` afterwards, and the secret never written to the output or kept in a variable that outlives the call longer than before. Does a cancelled prompt leave the terminal in raw mode or with echo off? What do the two callers do with a cancel (\`mcp login\`: the client secret and the pasted redirect)?
2. The trust question of the desktop app: the shown name (\`folder\`) and the exact path (\`workspace\`) are now two fields, and every approval and path use takes the exact one. Find EVERY use of either in \`apps/agent-app/electron/\` at ${B} and classify it (shown to a person; sent to the page; compared; used as a path; sent to the command line as an argument). A use of the shown name as a path, or of the exact path in something a person reads to decide, is a finding (the second is the defect these changes repair; the first would approve the wrong folder). After the third change \`trust status --json\` carries \`folder\` in every state in which it carries \`workspace\`: read \`trustStatusJson\` and each parser (the command line's own desktop controller, the app, the GUI's development script) and confirm they agree with the type; the branch the reviewer called unreachable (an askable status without \`folder\`): gone or justified?
3. Can the JSON's \`folder\` ever differ from what the plain \`trust status\` text shows for the same workspace (two routines)? There must be ONE function that writes a name out; name it and its callers.
4. The app's end-to-end script changed (a repository whose name holds a right-to-left override): it is run by no workflow; say what holds these changes in CI (unit cases) and what only that script holds.
5. The pending notes for the command line and the app that describe these changes: every sentence true at ${B}, in words a user understands, and none names an SDK package.`,
  },
  {
    key: 'lint-example-and-whole',
    prompt: `${COMMON}
YOUR SLICE: the lint configuration change and the example (\`git log --first-parent --grep='lint ignores\\|example builds' ${A}..${D}\`), every changed path that the other four reviewers do not read, and the range as a whole. The others read: the version commit and the release-note levels; the publishing path; the command line's stdio server modes; secret entry and the trust question.
1. \`.eslintrc.cjs\` at ${B} against ${A}: the ignore file \`.eslintignore\` is deleted and its patterns live in \`ignorePatterns\`; an override for tool configuration files went; \`examples/\` is anchored. By script, expand both pattern sets against the file list of the repository at ${B} (\`git ls-tree -r --name-only ${B}\`, with a minimatch-like matcher from ${ROOT}/node_modules if present, or reason pattern by pattern) and report every file that was linted by the root \`lint\` script before and is not now, and the reverse. A source file under \`packages/*/src\` or \`apps/*/src\` that lost its lint is a SHOULD. The entry that refuses an assertion on elapsed real time in test files (added earlier on this day) must still apply to every test file pattern: read the \`overrides\` and say which \`files\` globs carry it and whether any ignore pattern now hides test files it covered.
2. \`examples/nextjs\`: the two repaired files; the stream loop that ends on the reader's own \`done\` reads the same chunks in the same order (trace it, including the final chunk and a decoder flush if there is one). Since the lint change, are the example's files still linted by anything (the root script lints \`packages apps\`; \`next build\` runs its own lint from the example's directory with which configuration and ignore patterns now)? If the repaired failure can no longer occur because the files are ignored there, say so plainly: the repair is then held by nothing but the typecheck.
3. Every other changed path of \`git diff --name-only ${A} ${B}\` outside the slices named above: list them and read each.
4. Provenance and harness: \`git log --first-parent --merges --oneline ${A}..${D}\` (eleven merges, no direct commit), then one commit to ${B}; \`bash ${N}/counts.sh ${A} ${B}\` from ${ROOT} (it reads git objects): report every circumstance count that changed and the harness lines; and recount \`.github\` + \`scripts/harness\` + \`scripts/publish\` at \`c9dec4e87\` (main), ${A} and ${B}, with and without test files.
5. Text rules over the ADDED lines of \`git diff ${A} ${D}\` (not the generated changelogs): tracker ids, review labels, stage labels, Korean outside the localization data, other vendors' product names, history words in comments; judge each hit. Then over the 22 generated CHANGELOG sections at ${B}: a tracker id or a pull request number in the text of an entry (the short commit hash a tool prefixes is not one).
6. Leftovers by search with a positive control at ${B}: \`versions.json\` (the retained list was renamed), \`.eslintignore\`, \`normalizeTimeoutMs\`, \`RELEASE_VERSION\`, \`release-consistency\`, "one set", "5.0.0" outside changelogs and dated pages, \`takeFormat\` (still present on purpose until the pins move: say where).
7. What reaches \`main\` with this pull request besides the release: the hosted platform is delivered from \`main\` on every merge and builds on the workspace SDK source. From the range \`c9dec4e87..${B}\` (the whole promotion, not only your delta) name the SDK changes that refuse a value which was accepted (limits, provider \`timeout\` options) and check, by reading \`apps/agent-platform-robota\`, \`apps/agent-runtime\`, \`apps/agent-server\`, \`apps/personal-agent\` and \`packages/agent-platform\` at ${B}, that none of them passes such a value (a constant or a configuration default that is 0, negative, fractional or above 2^31-1, or a provider constructed with \`timeout: 0\`). A value that would now throw at start is a MUST: the delivery would take the platform down.`,
  },
]

phase('Check')
const checking = agent(CHECK, { label: 'check:release-head', phase: 'Check', schema: CHECKED, model: 'opus' })

const reviews = pipeline(
  SLICES,
  (s) => agent(s.prompt, { label: `review:${s.key}`, phase: 'Review', schema: FINDINGS, model: 'opus', agentType: 'pr-review-reviewer' }),
  (r, s) => {
    if (!r) return { key: s.key, failed: true }
    const blocking = r.findings.filter((f) => f.severity !== 'NIT')
    if (!blocking.length) return { key: s.key, review: r, verdicts: [] }
    return agent(
      `${COMMON}
YOU ARE THE VERIFIER, not a reviewer. Another reviewer of the slice "${s.key}" reported the findings below as blocking. Try to REFUTE each one by reading the code at ${B} yourself (and at ${A} or ${D} where the finding says something changed): is the cited line what the finding says, is the claimed path reachable, is it guarded elsewhere, and is the severity right under the definitions above? A finding you cannot reproduce from the code is UNPROVABLE, not confirmed. A real but minor point is DOWNGRADE_TO_NIT. One verdict per finding id with the evidence you read (file:line).

Findings:
${JSON.stringify(blocking, null, 1)}`,
      { label: `verify:${s.key}`, phase: 'Verify', schema: VERDICTS, model: 'opus' },
    ).then(
      (v) => ({ key: s.key, review: r, verdicts: v ? v.verdicts : [], verifierFailed: !v }),
      (e) => ({ key: s.key, review: r, verdicts: [], verifierFailed: true, error: String(e && e.message) }),
    )
  },
)

const [check, read] = await Promise.all([checking, reviews])
return { check, reviews: read.map((r, i) => r || { key: SLICES[i].key, failed: true }) }
