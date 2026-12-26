export const meta = {
  name: 'release-rehearsal-and-second-read',
  description: 'Before the SDK release: run the release and the pin move once on a copy behind a stand-in registry and prepare the product part as a pushed branch; in parallel, read the five pull requests merged since the first promotion read, each blocking finding put to a reader that tries to refute it',
  phases: [
    { title: 'Rehearse', detail: 'version plan, pack, release check, stand-in registry, pin move, product checks on a copy', model: 'opus' },
    { title: 'Prepare', detail: 'the product part of the pin move as a pushed branch, proven on the copy', model: 'opus' },
    { title: 'Review', detail: 'five readers of 6d6c8ea6e..e26523593', model: 'opus' },
    { title: 'Verify', detail: 'one adversarial verifier per reviewer with a blocking finding', model: 'opus' },
  ],
}

const ROOT = '<repo>'
const N = 'handoff/tools'
const S = '<scratch>'
const A = '6d6c8ea6e', B = 'e26523593'
const GIT_SSH = `export GIT_SSH_COMMAND="ssh -o UserKnownHostsFile=${S}/known_hosts -o StrictHostKeyChecking=yes -o HostKeyAlias=github.com"`

// ---------- rehearsal ----------
const REHEARSE = `
You rehearse an irreversible release on a copy. Read ${N}/remainder-briefs/pin-move-rehearsal.md first (why, what exists, limits), then the recipe it names and \`.agents/skills/release/SKILL.md\` at the tip.

The source is the repository at ${ROOT} (woojubb/robota). Take the commit \`${B}\` (\`git -C ${ROOT} rev-parse ${B}\` must resolve; it is the tip of \`origin/develop\` right now). Do NOT change that checkout: export the commit into your copy (\`git -C ${ROOT} archive ${B} | tar -x -C <copy>\`), as the recipe says.

Do, in this order, each heavy step once:
1. The copy, a repository in it, and the scoped install the recipe describes (this machine has the \`worktree-deps\` tool; read ~/.local/share/worktree-deps/AGENT-WORKFLOW.md for how to install explicit package scopes into a directory; if it refuses a directory outside a git worktree, use \`corepack pnpm install --frozen-lockfile\` in the copy and say so).
2. The version plan as the skill says: move the changesets of the command line and of the private packages it bundles aside (list which files you moved and by which rule you chose them: read each changeset's front matter), run \`pnpm run version\`, put nothing back in the copy. Record the table: package, from, to. No package may cross a major; say which packages get no new version.
3. Read three of the generated CHANGELOG entries (agent-core, agent-framework, agent-provider) as a user would and report anything untrue, duplicated or unreadable.
4. A generated product workspace and \`pnpm release:check\` there, as the skill says. Record its output (the list of what it WOULD upload must equal the version plan) and where the tarballs are.
5. The stand-in registry over those tarballs, \`@robota-sdk:registry=\` in the copy's \`.npmrc\`, then \`node scripts/product/adopt-sdk-pins.mjs --apply\` and the install it needs. Record what moved (product modules AND examples) and whether the lockfile step refused anything.
6. On the moved pins, WITHOUT changing any source yet: in \`packages/agent-cli\` typecheck, eslint, build, and \`vitest run\` once (it includes the wire replay of the source CLI and the launcher test); then typecheck of every other module whose pins moved (\`packages/agent-local-host\`, \`packages/agent-gui-web\`, the apps and provider modules the script touched; build what they import first), and their own unit suites if they have a \`test\` script and it takes under about five minutes each. Also the typecheck of the examples.
7. Stop the stand-in registry only if the next stage does not need it: it DOES (the next agent repairs what you found on this same copy), so leave it running and report its process id, port, and the exact environment needed to use the copy.

Report every failure of step 6 separately: file, case, message, and your classification with the evidence for it:
- \`product\`: the product module's source or test calls or expects something the new SDK changed on purpose (name the SDK change);
- \`sdk-defect\`: the SDK does something wrong or lost something by accident (this must be repaired in the SDK BEFORE the release: describe it precisely);
- \`test-of-the-copy\`: caused by the rehearsal itself (the stand-in registry, a missing build, the archive lacking git history) and not by the code;
- \`unknown\`.
Do not repair anything. Do not rerun a whole suite to see whether a failure repeats: run the failing file once more only if you need its output.
`
const REHEARSAL = {
  type: 'object',
  properties: {
    status: { type: 'string', enum: ['done', 'blocked'] },
    copy: { type: 'string', description: 'absolute path of the copy' },
    tarballs: { type: 'string', description: 'absolute path of the directory with the packed tarballs' },
    registry: { type: 'string', description: 'process id, port and the environment or .npmrc line needed to use the stand-in registry' },
    versionPlan: { type: 'string', description: 'the table package / from / to, and which changesets were moved aside' },
    releaseCheck: { type: 'string', description: 'the output of release:check' },
    pinMove: { type: 'string', description: 'what adopt-sdk-pins moved and what the lockfile step said' },
    failures: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          kind: { type: 'string', enum: ['product', 'sdk-defect', 'test-of-the-copy', 'unknown'] },
          where: { type: 'string' },
          message: { type: 'string' },
          evidence: { type: 'string' },
        },
        required: ['id', 'kind', 'where', 'message', 'evidence'],
      },
    },
    passed: { type: 'string', description: 'what ran green, with counts and durations' },
    skillProblems: { type: 'string', description: 'every place where the skill or the recipe was wrong, ambiguous or missing a step' },
    notRun: { type: 'string' },
  },
  required: ['status', 'copy', 'tarballs', 'registry', 'versionPlan', 'releaseCheck', 'pinMove', 'failures', 'passed', 'skillProblems', 'notRun'],
}

const PREPARE = (r) => `
You prepare the product's part of a pin move BEFORE the SDK it moves to is published, and prove it on a rehearsal copy. Read ${N}/remainder-briefs/pin-move-rehearsal.md first, then ${N}/remainder-briefs/PROTOCOL.md (the rules for implementers in this repository: one fact one decider, no compatibility, tests follow events, English, no tracker ids, changesets), then ${N}/remainder-briefs/pin-move-collected.md and ${N}/remainder-briefs/pin-move-set.md.

The rehearsal before you ran the release and the pin move on a copy and changed no source. Its result:
- copy: ${r.copy}
- tarballs: ${r.tarballs}
- stand-in registry: ${r.registry}
- what the pin move did: ${r.pinMove}
- what passed: ${r.passed}
- what was not run: ${r.notRun}
- failures on the moved pins:
${JSON.stringify(r.failures, null, 1)}

YOUR OUTCOME: a branch \`chore/product-part-of-the-pin-move\` pushed to origin (NO pull request: it cannot pass CI before the SDK is on npm), holding ONLY source, test, document and changeset changes of the product modules, such that on the rehearsal copy with the moved pins the checks of step 6 of the rehearsal pass.

What belongs on the branch:
1. The prepared commit \`origin/fix/settings-rule-removal-runs-the-command\` (cherry-pick it; resolve against the tip; its deletion case is red on the present pins by design and must be green on the copy).
2. A repair for every failure classified \`product\`: the smallest change that makes the product module right on the new SDK, with the SDK change it follows named in the commit message.
3. What MUST be in the same change as the pins because the product would otherwise be wrong on the new SDK, from pin-move-collected.md: the host's limits checked under their own option names in \`hostLimitsOf\` (\`subagentReadyTimeoutMs\`, \`brokerTimeoutMs\` with 0 kept, \`linkHandshakeTimeoutMs\`), and the bounds of the two MCP settings (\`mcp.callTimeoutMs\`, \`mcp.autoBackgroundMs\`) where the settings are read, each refused under the name a person wrote, with cases; the doc comments and documents that state those ranges; the comments the collected list names as false after the move.
4. NOT on this branch: everything the collected list marks as possible after the move without being needed for it (the deletion of the command line's own shutdown race in \`packages/agent-cli/src/modes/\`, the owner-link deadlines, the link-end reasons, the test rewrites). Two pull requests that are still open change \`packages/agent-cli/src/modes/\`: do not touch that directory at all. If a \`product\` failure can only be repaired there, report it instead.
5. Do NOT commit any \`package.json\` pin, any lockfile change, or anything of the rehearsal (\`.npmrc\`): the real pin move regenerates them from the real registry. \`git diff --stat origin/develop...HEAD\` must show no manifest and no lockfile.

How to work: you are in your own git worktree of the repository, at the tip of develop: create the branch there (\`git switch -c chore/product-part-of-the-pin-move origin/develop\` after \`git fetch origin\` with \`${GIT_SSH}\`). The worktree has the OLD pins, so it cannot prove your change; the copy can. Develop each change in the worktree, apply the same diff to the copy (\`git -C <worktree> diff origin/develop | git -C <copy> apply\`, or per commit), and run the affected check THERE: the failing file first, and at the end, once, in the copy: typecheck, eslint and \`vitest run\` of \`packages/agent-cli\`, and the typecheck of the other modules you changed. Commit with \`git -c user.name=woojubb -c "user.email=$(git log --author=woojubb -1 --format=%ae origin/develop)" commit\`, each message ending with the line \`Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>\`; push with \`${GIT_SSH}\`. A changeset for the command line (and one for a private package only if its rules ask for one) in its own file, saying what a user sees; none names an SDK package.

If a failure is an \`sdk-defect\`, or you find one: do NOT work around it in the product. Stop that item, describe the defect exactly (file, line, what it does, what it should do, the smallest repair, a case that would fail), and go on with the rest.

At the end stop the stand-in registry (kill its process, confirm it is gone) and leave the copy in place.
`
const PREPARED = {
  type: 'object',
  properties: {
    status: { type: 'string', enum: ['pushed', 'blocked'] },
    branch: { type: 'string' },
    head: { type: 'string' },
    commits: { type: 'string', description: 'one line per commit' },
    repaired: { type: 'string', description: 'each failure id and what was done' },
    sdkDefects: {
      type: 'array',
      items: {
        type: 'object',
        properties: { where: { type: 'string' }, defect: { type: 'string' }, repair: { type: 'string' }, failingCase: { type: 'string' } },
        required: ['where', 'defect', 'repair', 'failingCase'],
      },
    },
    finalChecks: { type: 'string', description: 'the final run on the copy with the branch applied: commands, counts, durations, anything red' },
    leftForAfter: { type: 'string', description: 'what was deliberately not done and belongs to pull requests after the pin move' },
    registryStopped: { type: 'string' },
    decisions: { type: 'string' },
  },
  required: ['status', 'branch', 'head', 'commits', 'repaired', 'sdkDefects', 'finalChecks', 'leftForAfter', 'registryStopped', 'decisions'],
}

// ---------- second read ----------
const COMMON = `
You are one reviewer of what \`develop\` gained after a first promotion-level read, in the repository at ${ROOT} (woojubb/robota; the checkout is detached at an older commit: read with git objects only, \`git show ${B}:<path>\`, \`git diff ${A} ${B}\`, never the working files). Your subject is \`git diff ${A} ${B}\`: five merged pull requests (\`git log --first-parent --format='%h %s' ${A}..${B}\`), each reviewed alone with zero actionable findings. They are: the SDK packages keep independent versions and name every sibling exactly (the owner refused one shared version after it had been merged, so this takes the shared number back and keeps the exact siblings); one publishing run that uploads the versions the registry lacks and loads them together with the registry's own files of the siblings they name; one place deciding what a provider \`timeout\` means; two release notes limited to what holds; documents and two assertions left behind. Background: ${N}/remainder-briefs/independent-versions.md and review-repairs.md; the first read is ${N}/remainder-results/promotion-review-12.md.

Hard limits: read only; never change the checkout or write inside the repository; scratch files under ${S}/promo13/<your-label>/ only. No \`gh\`, no GitHub API, no test suites, builds or installs, no \`docker\`, no \`ssh\`, no \`npm publish\`. Reading the PUBLIC npm registry with \`npm view <name>@<version> --json --registry=https://registry.npmjs.org/\` is allowed where your slice says so. A short read-only node script (a pure function copied out of the source) is fine. Use \`command grep\`; \`git grep -E\` has no \\b here, use \`git grep -P\` and prove an empty result with a positive control.

Standard: one place decides a fact; no second implementation beside an existing one; no legacy compatibility or shim. A test's result changes only when the code under test changes. Repository text is English, without tracker ids in code, tests, file names and commit messages, names no other vendor's product; a comment says what holds now; a sentence about a whole kind that the code does not bear out is a finding. Severity: MUST — wrong behaviour, a broken contract, a security problem, a release that could publish an incoherent, unloadable or unintended set, a lost assertion. SHOULD — a real problem worth repairing before main. NIT — everything else. Report only what you verified at ${B}, with file:line and evidence; say what you read (covered) and what you did not (notCovered).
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
    key: 'publish-operator',
    prompt: `${COMMON}
YOUR SLICE: the publishing path as an OPERATOR and for correctness — \`scripts/publish/\` whole at ${B} (every file, not only the diff), its tests, \`.agents/skills/release/SKILL.md\`, \`content/development/README.md\` ("Publishing"). This will upload about 21 packages to the public registry in one run; nothing uploaded can be replaced.
1. Walk the run in your head from the dispatch to the receipt, script by script, with the real numbers: 24 packed members, 21 or 22 whose version the registry lacks, 2 or 3 that it has. For each step name the file and function and what it reads and writes. Where is the list of what to upload decided, and is it decided ONCE (the same list in the check before the approval, in the upload, in the receipt)? What if the registry changes between preparation and upload (someone publishes one of the versions in between)?
2. The rule on the packed manifests (copy it into a scratch script and run it): two members at different versions pass; a sibling named at another version than that sibling's own packed version is refused; caret, tilde, \`*\`, \`workspace:\` left in a packed manifest, a peer, an optional, an alias, a dependency on a scope name that is not a member — each refused with a message that names package and field.
3. Reading the registry: which endpoint, what is trusted from the answer, what happens on a 404 for a package that has never been published (a NEW package), on a network error, on a truncated or non-JSON answer, on a version that exists without integrity. Is "the registry does not have this version" ever concluded from an error (that would upload over a version that exists and fail late, or skip the published-sibling check)? A time limit that is a bound and not a pass condition?
4. The load check with published siblings: which siblings are fetched (the ones uploaded packages name, also through each other), how their bytes are checked against the registry's integrity BEFORE they are unpacked, how unpacking is confined (a tarball entry with \`..\` or an absolute path, a symlink), and that a published sibling which itself names a sibling by a range is refused. Then the hole a reviewer named: a published member that NO uploaded package names is not checked — after this release, can such a member still carry a caret on a sibling (look at the real packages: with \`npm view\` read the \`dependencies\` of the published versions of the members that will NOT be uploaded: \`@robota-sdk/agent-roundtable\`, \`@robota-sdk/agent-organization\`, \`@robota-sdk/product-config\`, and say whether any names a sibling by a range)? If one does, the release notes would list it among versions that belong together while it admits others: that is a SHOULD with the smallest repair (a changeset that gives it a version).
5. The upload: waves from the packed dependencies over the upload list only (a dependency that is NOT uploaded because the registry has it: is it treated as satisfied?), at most four at a time, stop at the first failure, the resume by a rerun of the failed job (what does it re-read: the retained artifact of the same run?), and the refusal of a version the registry has with other bytes. After a stop in wave 2: is every uploaded package's every sibling on the registry (the invariant)? What moves \`latest\`, and when?
6. The skill and the developer page against the scripts: every command and input named exists with those arguments; the order is safe; what to do after a half-way stop is written and true; the tag command; the prerequisite check for a package whose last publication was made by a person (the skill says \`npm view <package> _npmUser\` names GitHub Actions: for a package first published by hand with a trusted publisher registered later, that check reads "a person" although trust exists; and for one whose trust was never completed it is the right alarm — \`@robota-sdk/agent-roundtable-acp\` is such a package: say exactly what an operator must do for it before the run and whether the documents say it).`,
  },
  {
    key: 'publish-security',
    prompt: `${COMMON}
YOUR SLICE: the publishing path as an ADVERSARY — \`.github/workflows/publish.yml\` whole at ${B}, \`scripts/release/__tests__/release-security.test.mjs\` and \`publish-latest.test.mjs\`, and the scripts the workflow calls (\`scripts/publish/\`). Compare with ${A} and with \`c9dec4e87\` (the version on \`main\`).
1. Jobs and permissions: for every job, its \`permissions\`, its \`environment\`, what it checks out (which ref), what it installs and executes. \`id-token: write\` only in the job that uploads, behind the approval environment; nothing else can upload. The trusted-publishing identity (workflow file name, environment name, job name) is what it was on main: diff them.
2. The binding: the tag \`sdk-<first 12 hex digits>\` is checked against the dispatched commit and the tip of main BEFORE anything of the repository is installed or run, and main is checked again in the upload job after the approval. Try to break the tag check in your head and with the test's own harness (read how the test runs the step in a real repository): an annotated tag versus a lightweight one, a tag pointing at a tree or another tag, upper-case hex, 11 or 13 digits, a branch with the same name, a tag name with shell metacharacters. Is the tag name ever interpolated into a shell line from a workflow expression (it must come through \`env:\`)?
3. Preparation now reads the public registry and downloads, unpacks and LOADS (executes the entry modules of) published sibling tarballs in a job before the approval. What can that code reach: which secrets and tokens are in that job's environment (\`GITHUB_TOKEN\` with which permissions, any npm token, the OIDC request token), can it write to the artifact that the upload job later publishes (the retained tarballs), and is the artifact's content bound to what was checked (digests recorded before and verified after)? The packages are the repository's own published versions and their integrity is checked against the registry: say what an attacker would need to control for this to matter, and whether the load runs in a way that confines it (separate process, no inherited secrets). A concrete path from a loaded module to the published bytes without a later check is a MUST; a missing confinement that needs registry compromise is a NIT with the reasoning.
4. Untrusted input: every \`\${{ ... }}\` in a \`run:\` line (there must be none), every input (\`component\`, the tag) and how it is validated, every file name taken from a tarball or from registry JSON and used in a path or a command.
5. The security test: for each property in 1 to 4 name the assertion that fails if it is broken (the first read found the re-check of main before the upload unasserted; it was added: confirm it by reading and say what removing the workflow line would do). List properties that still have no assertion.
6. The other release workflows (\`release-image.yml\`, the tag workflow, native builds): does any of them still expect a per-package SDK tag, a version-shaped SDK tag or \`RELEASE_VERSION\`/\`RELEASE_PACKAGE\` (\`git grep -P\` over \`.github\` and \`scripts\` at ${B}, with a positive control)? Does an \`sdk-<hex>\` tag start anything it should not (a native CLI release, an image)? Read each workflow's \`on:\` filters against the new tag form.`,
  },
  {
    key: 'versions-and-notes',
    prompt: `${COMMON}
YOUR SLICE: the versions side and the release notes — \`.changeset/\` whole at ${B} (config and every pending file), \`scripts/release/__tests__/release-plan.test.mjs\`, \`scripts/release/version.mjs\` and what it calls, every \`package.json\` under \`packages/\`, and the documents about versions (ARCHITECTURE.md, CONTRIBUTING.md, README.md, \`scripts/product/templates/README.md\`, \`content/guide/sdk.md\`, \`migration.md\`, \`plugins.md\`, \`examples/README.md\`, the READMEs and SPECs in the diff, the website strings in \`apps/www/src/messages/home/*.json\`).
1. By script over the manifests at ${B}: every public package except the command line names every \`@robota-sdk/\` sibling in \`dependencies\` as \`workspace:*\`; none in peers, peer meta or optionals; list the sibling \`devDependencies\` and their specifiers. No \`fixed\` or \`linked\` group in the config; what does \`updateInternalDependencies\` say and what does it do to a dependent when a sibling at \`workspace:*\` gets a patch (the plan test asserts dependents move by a patch: read how).
2. By script over the pending changesets: for each file its packages and levels. Which name the command line or \`agent-local-host\` or another PRIVATE package (the skill says those are moved aside for an SDK release: is "private packages the command line bundles" a rule a script or a person can apply without guessing — list exactly which files it selects, and any file that names BOTH a private module and an SDK package, which must not exist)? Compute the version plan by hand from the levels and the dependency graph (highest level per package, then a patch for every dependent, direct and indirect) and give the table; no package may cross a major; compare with the expected plan in ${N}/remainder-briefs/pin-move-rehearsal.md and explain every difference (a changeset merged later may add \`product-config\`).
3. A changeset whose level is too low for what it says: read every pending SDK changeset's text against its level by the repository's rule (CONTRIBUTING "Changesets"; a removed or renamed export, a value that was accepted and is refused now, or a changed contract of an exported port is a minor). List each mismatch with the sentence that shows it.
4. The note that replaced the one-set note (\`sdk-packages-name-exact-siblings.md\`): true, plain, tells a user what changes for them (installing a package now brings exactly the siblings it was built with; the five packages whose sibling peer became a dependency) and what to do. It will appear in the changelog of 17 packages: does it read right in each (a sentence that is true only of five packages must say so)?
5. The documents: every sentence about versions, ranges, peers and installing, against the manifests and against what npm serves TODAY (the docs site deploys when this reaches main, minutes before the publish): \`npm view\` the latest versions of agent-framework, agent-provider and agent-tools and check that the guide's recommended command (latest of all, saved exactly) gives a coherent set today, before the release, and will after it. Any leftover of one shared number, "the same version", a first set or 5.0.0 (\`git grep -P\` with a positive control) is a finding; history in changelogs is not.
6. The Korean website string was changed too (\`ko.json\`): is it the same statement as the English one, and is Korean allowed in that file by \`scripts/harness/check-repository-language.mjs\`?`,
  },
  {
    key: 'provider-timeout',
    prompt: `${COMMON}
YOUR SLICE: one place deciding what a provider \`timeout\` means — \`git diff ${A} ${B} -- packages/agent-core packages/agent-provider packages/agent-framework\` (read every changed non-test file whole at ${B}, and the tests for what they prove), with the pending changesets that name these packages.
1. \`readProviderTimeout\` (or however the one function is named): copy it into a scratch script and run it over 0, -1, NaN, Infinity, -Infinity, 1.5, 0.4, 1, 2^31-1, 2^31, 1e12, a numeric string, null and undefined; compare with its doc and with every caller (the idle bound of a call, the managed idle clock, the factory). Is there any remaining second reading of the setting in agent-core, agent-framework or agent-provider (\`git grep -n 'timeout' \` narrowed to the provider settings path: follow the number from the settings schema to each timer)?
2. The provider constructors: each provider that takes \`timeout\` (list ALL provider classes and factories exported by agent-provider at ${B} and say for each: takes it or not, checks it with \`requireTimerLimit\` or not, before anything is created or not). One that takes it and does not check it, or checks it after it has built a client, is a finding. What does a host get that passed \`timeout: 0\` before (two providers dropped it silently) — a refusal now: is that in the changeset, at the right level, with the words a user needs?
3. The factory path for a provider that takes NO timeout (one such provider exists): the setting then acts only as the idle bound; is that said where a user reads it?
4. A fractional setting is rounded up and a fractional OPTION is refused: is that difference stated in both places and consistent with the rule for hook timeouts in agent-core (rounded up) and for other options (refused)? Say whether the two treatments are one rule ("a setting a person writes is normalized, an option a host passes is refused") applied consistently across the delta, or an inconsistency.
5. Managed providers and executors: a provider constructed with an executor or with a ready client still validates \`timeout\` (a reviewer noted no case constructs one with an executor: confirm the code path by reading).
6. The command line pins published SDK and constructs providers from settings through its own path (\`packages/agent-cli/src\`, \`packages/agent-framework/src/command-api/provider/\`): after the pin move, can any settings value reach a provider constructor that now throws (the factory must have normalized it first)? Follow one openai-compatible provider and one of the two that used a truthiness check.`,
  },
  {
    key: 'documents-and-whole',
    prompt: `${COMMON}
YOUR SLICE: everything else in the delta, and the delta as a whole. \`git diff --name-status ${A} ${B}\` lists the files; other reviewers read \`scripts/publish\`, \`.github/workflows/publish.yml\`, the release skill, \`.changeset\`, the manifests, the version documents, and the provider timeout in agent-core, agent-provider and agent-framework. You read every other changed file whole (among them \`vendor/robota-workflows/README.md\`, \`packages/product-config/README.md\`, \`content/guide/providers.md\`, \`content/guide/plugins.md\`, \`packages/agent-cli/src/terminal-output/for-person.ts\`, the two rewritten release notes, \`scripts/harness/workspace-packages.mjs\`, \`scripts/publish/__tests__/registry-versions.test.mjs\`, \`apps/\`), and then:
1. Each changed document sentence by sentence against the code at ${B}. The workflow artifact's instructions: the order they state (SDK released first; an artifact qualified against exactly the versions about to be pinned; the pin change takes a new artifact only when the pinned one does not qualify) against what \`scripts/product/generate-workspace.mjs\` really refuses (read the check: which peer ranges against which versions) and against the release skill's pin step. The pinned artifact's peers are caret ranges from 3.3.0: with the version plan (agent-core 3.7.0, agent-framework 3.8.0, agent-interface 3.7.0, agent-provider 3.6.0, agent-tools 3.4.0) does the pinned artifact still qualify by that check? Say so with the numbers.
2. The providers guide's new section on the request timeout against the code (the other reviewer checks the code itself; you check that the guide says the same as \`packages/agent-provider/docs/\`).
3. The two rewritten release notes and the doc comment in \`for-person.ts\`: every sentence true of the function as it is (copy \`nameForTerminal\` into a scratch script and run the names the notes mention).
4. Provenance and harness: \`git log --first-parent --merges --oneline ${A}..${B}\` (five merges, no direct commit); \`bash ${N}/counts.sh ${A} ${B}\` run from ${ROOT} reads git objects: report every circumstance count that changed and the harness lines; the publishing change says it grew \`.github\` + \`scripts/harness\` + \`scripts/publish\` from 6,991 to 7,166 lines: recount at both commits and at \`c9dec4e87\` (\`git ls-tree -r --name-only <commit> -- .github scripts/harness scripts/publish | xargs -I{} git show <commit>:{} | wc -l\` or equivalent) and give the three numbers.
5. Text rules over the ADDED lines of the delta: tracker ids, review labels, stage labels, Korean outside the localization data, other vendors' product names, history words in comments ("previously", "no longer", "used to", "as before"); judge each hit.
6. Leftovers by search with a positive control at ${B}: \`release-consistency\`, \`RELEASE_PACKAGE\`, \`RELEASE_VERSION\`, \`publish:beta\`, \`fixed\` in the changeset config, "one set", "same number", "5.0.0" outside changelogs and dated release pages, a per-package SDK tag (\`sdk-agent-\`), \`normalizeTimeoutMs\`, \`withTimeoutATimerHolds\`.
7. What no reviewer of this round reads: list every changed path that is outside all slices and read it.`,
  },
]

phase('Rehearse')
const rehearsalChain = (async () => {
  const r = await agent(REHEARSE, { label: 'rehearse:release-and-pin-move', phase: 'Rehearse', schema: REHEARSAL, model: 'opus' })
  if (!r) return { stage: 'rehearsal', failed: true }
  if (r.status !== 'done') return { stage: 'rehearsal', rehearsal: r }
  log(`rehearsal done: ${r.failures.length} failures on the moved pins (${r.failures.filter((f) => f.kind === 'sdk-defect').length} classed as SDK defects)`)
  const p = await agent(PREPARE(r), { label: 'prepare:product-part', phase: 'Prepare', schema: PREPARED, model: 'opus', isolation: 'worktree' })
  return { stage: p ? 'prepared' : 'prepare-failed', rehearsal: r, prepared: p }
})()

const reviews = pipeline(
  SLICES,
  (s) => agent(s.prompt, { label: `review:${s.key}`, phase: 'Review', schema: FINDINGS, model: 'opus', agentType: 'pr-review-reviewer' }),
  (r, s) => {
    if (!r) return { key: s.key, failed: true }
    const blocking = r.findings.filter((f) => f.severity !== 'NIT')
    if (!blocking.length) return { key: s.key, review: r, verdicts: [] }
    return agent(
      `${COMMON}
YOU ARE THE VERIFIER, not a reviewer. Another reviewer of the slice "${s.key}" reported the findings below as blocking. Try to REFUTE each one by reading the code at ${B} yourself (and at ${A} where the finding says something changed): is the cited line what the finding says, is the claimed path reachable, is it guarded elsewhere, and is the severity right under the definitions above? A finding you cannot reproduce from the code is UNPROVABLE, not confirmed. A real but minor point is DOWNGRADE_TO_NIT. One verdict per finding id with the evidence you read (file:line).

Findings:
${JSON.stringify(blocking, null, 1)}`,
      { label: `verify:${s.key}`, phase: 'Verify', schema: VERDICTS, model: 'opus' },
    ).then(
      (v) => ({ key: s.key, review: r, verdicts: v ? v.verdicts : [], verifierFailed: !v }),
      (e) => ({ key: s.key, review: r, verdicts: [], verifierFailed: true, error: String(e && e.message) }),
    )
  },
)

const [rehearsal, read] = await Promise.all([rehearsalChain, reviews])
return { rehearsal, reviews: read.map((r, i) => r || { key: SLICES[i].key, failed: true }) }
