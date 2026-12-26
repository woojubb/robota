export const meta = {
  name: 'remainder-lanes',
  description: 'Finish open lines of the remainder issue: per lane, one pull request at a time is implemented in its own worktree, reviewed, repaired, checked and merged into develop',
  phases: [
    { title: 'Implement', detail: 'one pull request per unit, in an isolated worktree', model: 'opus' },
    { title: 'Review', detail: 'pr-review-reviewer on the completed diff', model: 'opus' },
    { title: 'Fix', detail: 'findings, failed checks or a conflict with develop', model: 'opus' },
    { title: 'Finish', detail: 'verdict posted, checks awaited, merged, branch deleted', model: 'opus' },
  ],
}

const ROOT = '<repo>'
const S = '<scratch>'
const N = 'handoff/tools'
const B = `${N}/remainder-briefs`
const SSH = `export GIT_SSH_COMMAND="ssh -o UserKnownHostsFile=${S}/known_hosts -o StrictHostKeyChecking=yes -o HostKeyAlias=github.com"`

const lanes = (args && args.lanes) || []

const RULES = `
Hard limits, all of them:
- No \`docker\`. No \`ssh\` except git over SSH with exactly this in every shell that fetches or pushes: ${SSH}
- No paid model call, no \`npm publish\`, no tag, no push to \`develop\` or \`main\`, no edit of an SDK version pin in any \`package.json\` and no edit of \`pnpm-lock.yaml\`.
- No broad test runs: run only the test files you changed or added, once each, plus the changed package's typecheck, and eslint and prettier on changed files. Other agents share this machine.
- Scratch files only under ${S}/units/<your unit key>/. Nothing else outside your worktree is written.
- \`gh\` only to act (create the pull request, post one comment, merge); never a polling loop of \`gh\`. Pull request state is read from the file ${N}/pr-status.json, which one reader rewrites every two minutes (\`pulls["<number>"]\` has \`head\`, \`mergeable\`, \`mergeState\`, \`checks\`).
- Repository text (code, tests, comments, commits, pull request text) is English, names no other vendor's product, and carries no local path, no person's name or e-mail and no issue or pull request number in code, tests, file names or commit messages (a pull request BODY may say "Part of #5732").
- Commit as the repository owner: \`git -c user.name=woojubb -c user.email="$(git log --author=woojubb -1 --format=%ae origin/develop)" commit ...\`; the message ends with the line \`Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>\`.
`

function unitText(u) {
  return `UNIT ${u.key}: ${u.title}
Branch name: \`${u.branch}\`
Packages you may change: ${u.packages}
Your brief(s): ${u.briefs.map((b) => `${B}/${b}`).join(', ')}
Your lines in them: ${u.lines}
${u.extra ? `More for this unit: ${u.extra}\n` : ''}${u.override ? `EXCEPTION for this unit, which overrides the matching hard limit further down: ${u.override}\n` : ''}${u.shared ? `Files another unit edits at the same time (touch only your part; expect to merge \`origin/develop\`): ${u.shared}\n` : ''}`
}

function implPrompt(u) {
  return `You implement ONE pull request in the repository woojubb/robota, in your own git worktree (your working directory). Nobody will answer questions: decide by the protocol and the brief, and say in your result what you decided.

First read ${B}/PROTOCOL.md whole (it binds), then your brief(s), then the code they name. The briefs were made by reading the tip of \`develop\`; confirm each claim in the code before you build on it. A recommendation in the brief is the decision unless the code argues against it; if it does, take the better way and say so in \`decisions\` with the evidence.

${unitText(u)}
How to work:
1. ${SSH} ; \`git fetch origin\` ; create your branch from the freshly fetched \`origin/develop\` (\`git checkout -b ${u.branch} origin/develop\`). Earlier units of your lane may have merged minutes ago: always start from the fetched tip.
2. Dependencies: \`~/.local/bin/worktree-deps install --at "$(git rev-parse --show-toplevel)" --package <exact package name>\` for each package you change; a test that imports a sibling package through its build needs \`corepack pnpm --filter "<package>^..." run build\` first. Do not run a full-workspace install.
3. Make the change the brief describes, with the cases it names. Every new case must fail without the product change it is for: check it once by reverting the product line locally, then restore it. A case follows an event, a returned promise or a clock or seam it controls; never a guessed duration, a retry, a longer timeout or a skip.
4. Changesets as PROTOCOL.md says (an SDK package and the command line never in one file; rewrite a pending changeset that describes the same behaviour instead of contradicting it). \`docs/SPEC.md\` only when a contract changes, and then its sentence is rewritten.
5. Run your changed test files once, the typecheck of each changed package, eslint and prettier on the changed files, and \`node scripts/harness/check-repository-language.mjs\`.
6. Commit (small commits, each message says the reason), push the branch, and open the pull request against \`develop\` with \`gh pr create --base develop --head ${u.branch} --title "<conventional title>" --body-file <a file in your scratch directory>\`. The body: outcome, why, the change, what was checked (commands and results), what it leaves for the command line after the pin move if anything, \`Part of #5732\`, and as its last line \`🤖 Generated with [Claude Code](https://claude.com/claude-code)\`.
7. Do NOT wait for checks and do NOT merge: a reviewer and a finisher follow you. Stop any process you started (a PTY broker, a watcher). Leave the worktree as it is.

If, after reading the code, every line of the unit is already done or is rightly left as a stated limit, change nothing, open no pull request, and return status "closed" with the file and line that states it. If you cannot make a correct change (for example a measurement rules every candidate out), return status "blocked" with the measured reason; do not substitute a skip or a longer limit.
${RULES}
Return: status; pr (the number, 0 if none); branch; head (the full SHA you pushed); summary (what changed, 5 to 10 lines); files (changed paths); checks (each command and its result); changesets (file, packages, level); afterPinMove (exactly what the command line has to do after the pin move, or "nothing"); decisions (each one taken differently from the brief, with evidence, or "none"); beside (anything wrong at the tip that you verified and did not repair, or "nothing").`
}

function reviewPrompt(u, impl, head, round, earlier) {
  return `Review a completed pull request of woojubb/robota against its accepted outcome. Read only: do not change any checkout, write nothing inside a repository, run no suite, build or install, and do not call \`gh\`. Work in ${ROOT} with local git objects: ${SSH} ; \`git fetch origin ${impl.branch}\` ; then read \`git diff origin/develop...${head}\` (file by file, with context) and \`git log --format='%h %s%n%b' origin/develop..${head}\`. Scratch files only under ${S}/units/${u.key}/review/.

The pull request: number ${impl.pr}, branch \`${impl.branch}\`, head ${head}.
The accepted outcome is the unit below, as its brief describes it (read the brief's lines and ${B}/PROTOCOL.md, whose rules bind the change):
${unitText(u)}
What the author reports: ${impl.summary}
Decisions the author took differently from the brief: ${impl.decisions}
${round > 1 ? `This is review round ${round}. Earlier findings, each of which must be resolved in the diff as it stands now (read what the repair changed, and read the whole diff again for what the repair may have broken):\n${JSON.stringify(earlier, null, 1)}\n` : ''}
Judge, with file:line evidence for every finding:
- Does the diff do what the line asks, completely, and nothing beside it? Is each decision of the author sound?
- One place decides each fact; no second implementation beside an existing one; no compatibility shim or staged removal.
- Every new or changed case: name the product line whose removal makes it fail (a mutation check by reading). A case that would still pass without the change it is for is a finding. A case must follow an event, a returned promise or a seam it controls: no guessed duration, sleep, poll, retry, raised time limit or skip; nothing left behind when it fails or times out; no dependence on the platform's path spelling.
- Behaviour on Windows and on Bun where the change touches pipes, paths, signals, consoles, process ends or regular expressions.
- Changesets: right packages, right level (minor when the contract of an exported port changes), an SDK package and the command line never in one file, no sentence a pending changeset contradicts. SPEC sentences rewritten, not appended; no listing of what code shows.
- Claims: every sentence of a comment, a document, a changeset and the pull request's commit messages is true of the code at ${head}; a sentence about a whole kind that the code does not bear out is a finding.
- Text rules: English, no tracker ids in code, tests, file names or commit messages, no other vendor's product name, comments say what holds now and tell no history.
Severity: MUST (wrong behaviour, a broken contract, a lost assertion, a security problem), SHOULD (a real problem worth repairing before the merge: a false claim, a case that can pass for the wrong reason, a missing case for a stated behaviour, a wrong changeset level), NIT (everything else; recorded, not repaired).

Return: head (${head}); findings (each with id, severity, file, line, summary, evidence); actionable (the number of MUST and SHOULD findings); verdict (the text to post on the pull request, in English, complete in itself: first line "**pr-review-reviewer verdict on \`${head}\`**", then what was read and checked, the findings by severity, what was not covered, and as the LAST line exactly "ACTIONABLE FINDINGS: <actionable>").`
}

function fixPrompt(u, impl, head, why, details, round) {
  return `You repair ONE open pull request of woojubb/robota in your own git worktree (your working directory). Nobody will answer questions.

The pull request: number ${impl.pr}, branch \`${impl.branch}\`, current head ${head}. Read ${B}/PROTOCOL.md (it binds) and the unit:
${unitText(u)}
Why you are called: ${why === 'review' ? 'the reviewer reported blocking findings (below). Resolve every MUST and SHOULD. If a finding is wrong, do not change the code for it: say in \`disputed\` why, with file:line evidence, and the next reviewer will judge it.' : why === 'conflict' ? 'the branch no longer merges into `develop`, because `develop` moved. Merge `origin/develop` into the branch (a merge commit, no rebase, no force push), resolve the conflicts so that both changes hold, and run the changed test files of the files you resolved.' : 'the pull request cannot be merged as it is (below): a check failed or its state is not clean. Find the cause in the log before you change anything. A red job your diff cannot explain is named with its test and file; it is not rerun blindly and never hidden by a retry, a skip or a longer limit.'}
${JSON.stringify(details, null, 1)}

How to work:
1. ${SSH} ; \`git fetch origin\` ; \`git checkout --detach origin/${impl.branch}\` (the branch may be checked out in another worktree, so stay detached).
2. Dependencies as needed: \`~/.local/bin/worktree-deps install --at "$(git rev-parse --show-toplevel)" --package <exact package name>\`; sibling builds with \`corepack pnpm --filter "<package>^..." run build\`.
3. Repair. A new or changed case must fail without the product change it is for. Run the changed test files once, the package typecheck, eslint and prettier on changed files, \`node scripts/harness/check-repository-language.mjs\`.
4. Commit and \`git push origin HEAD:refs/heads/${impl.branch}\` (a fast-forward of the branch; never force). Stop any process you started.
${RULES}
Return: head (the full SHA now at the tip of the branch); summary (what you changed, per finding or cause); disputed (findings you did not act on, with evidence, or "none"); checks (each command and its result).`
}

function finishPrompt(u, impl, head, verdict) {
  return `You finish ONE reviewed pull request of woojubb/robota: post the verdict, wait for the checks, merge, delete the branch. Work in ${ROOT}. You change no file of any checkout and switch no branch there; scratch files only under ${S}/units/${u.key}/finish/. Nobody will answer questions.

The pull request: number ${impl.pr}, branch \`${impl.branch}\`, reviewed head ${head}. The reviewer's verdict (zero actionable findings) to post, exactly as it is:
-----
${verdict}
-----
Steps, in order:
1. Write the verdict to a file in your scratch directory and post it: \`gh pr comment ${impl.pr} --body-file <file>\`.
${u.windows ? `2. This change touches behaviour that differs by platform. Dispatch every suite on macOS and Windows on the head: \`gh workflow run native-windows-ci.yml --ref ${impl.branch}\`; after 15 seconds find the run once: \`gh run list --workflow native-windows-ci.yml --branch ${impl.branch} --limit 1 --json databaseId,headSha,status\` and check that its headSha is ${head}. It takes about 35 minutes. Read it with \`gh run view <id> --json status,conclusion\` no more often than every five minutes (one shell command may \`sleep 300\` between two reads), for at most 70 minutes. When it completes, list what is not green: \`gh run view <id> --json jobs --jq '.jobs[]|select(.conclusion!="success" and .conclusion!="skipped")|[.name,.conclusion]|@tsv'\`. If anything failed, get the failing test and its message with \`gh run view <id> --job <job id> --log-failed\` (filtered to the failing lines), post nothing, do NOT merge, and return merged false, reason "platform-failed" with the job, the test file, the case and the assertion message.` : '2. (No platform run for this unit.)'}
3. Wait for the pull request's own checks by reading ${N}/pr-status.json (python3 or jq on \`pulls["${impl.pr}"]\`): every two minutes (\`sleep 120\` inside a shell loop of at most nine minutes per command), for at most 60 minutes. Go on when its \`head\` is ${head} and \`checks\` is "SUCCESS" and \`mergeState\` is "CLEAN". If \`readAt\` in the file is older than ten minutes, read the state once with \`gh pr view ${impl.pr} --json headRefOid,mergeable,mergeStateStatus,statusCheckRollup\` instead.
   - If \`head\` is not ${head}: do not merge; return merged false, reason "head-moved".
   - If \`mergeable\` is "CONFLICTING" or \`mergeState\` is "DIRTY": return merged false, reason "conflict".
   - If \`checks\` is "FAILURE" or "ERROR": run \`gh pr checks ${impl.pr}\` ONCE, find the failed job, read its failing lines with \`gh run view <run id> --job <job id> --log-failed\` (filter to the test name, the assertion and the error), and return merged false, reason "checks-failed" with job, test file, case and message. Do not rerun anything.
   - If 60 minutes pass without a result: return merged false, reason "checks-pending" with what the file shows.
4. Merge: \`gh pr merge ${impl.pr} --merge --match-head-commit ${head}\`. Confirm with \`gh pr view ${impl.pr} --json state,mergeCommit\` that the state is MERGED; only then delete the remote branch: ${SSH} ; \`git push origin --delete ${impl.branch}\`.
Never merge on anything less than green checks on exactly ${head}${u.windows ? ' and a green platform run on that head' : ''}. Never force, never rerun a job, never edit the pull request's code.
${RULES}
Return: merged (true or false); mergeSha (the merge commit, or ""); reason ("merged", "conflict", "checks-failed", "platform-failed", "head-moved" or "checks-pending"); details (for a failure: job, test file, case, message; otherwise what you saw); platformRun (the run id, or "").`
}

const IMPL = {
  type: 'object',
  properties: {
    status: { type: 'string', enum: ['pr', 'closed', 'blocked'] },
    pr: { type: 'integer' },
    branch: { type: 'string' },
    head: { type: 'string' },
    summary: { type: 'string' },
    files: { type: 'string' },
    checks: { type: 'string' },
    changesets: { type: 'string' },
    afterPinMove: { type: 'string' },
    decisions: { type: 'string' },
    beside: { type: 'string' },
  },
  required: ['status', 'pr', 'branch', 'head', 'summary', 'files', 'checks', 'changesets', 'afterPinMove', 'decisions', 'beside'],
}
const REVIEW = {
  type: 'object',
  properties: {
    head: { type: 'string' },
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
    actionable: { type: 'integer' },
    verdict: { type: 'string' },
  },
  required: ['head', 'findings', 'actionable', 'verdict'],
}
const FIX = {
  type: 'object',
  properties: { head: { type: 'string' }, summary: { type: 'string' }, disputed: { type: 'string' }, checks: { type: 'string' } },
  required: ['head', 'summary', 'disputed', 'checks'],
}
const FIN = {
  type: 'object',
  properties: {
    merged: { type: 'boolean' },
    mergeSha: { type: 'string' },
    reason: { type: 'string' },
    details: { type: 'string' },
    platformRun: { type: 'string' },
  },
  required: ['merged', 'mergeSha', 'reason', 'details', 'platformRun'],
}

async function runUnit(u) {
  let impl
  if (u.existing) {
    impl = { status: 'pr', files: '', checks: '', changesets: '', afterPinMove: '', decisions: 'none', beside: '', ...u.existing }
    const upd = await agent(fixPrompt(u, impl, impl.head, 'conflict', { reason: 'the base moved under an already reviewed pull request', details: u.existing.note || '' }, 0), {
      label: `update:${u.key}`, phase: 'Fix', schema: FIX, model: 'opus', isolation: 'worktree',
    })
    if (!upd) return { key: u.key, state: 'failed', why: 'the update returned nothing', impl }
    impl = { ...impl, head: upd.head, summary: `${impl.summary} Then brought up to date with develop: ${upd.summary}` }
  } else {
    impl = await agent(implPrompt(u), { label: `implement:${u.key}`, phase: 'Implement', schema: IMPL, model: 'opus', isolation: 'worktree' })
  }
  if (!impl) return { key: u.key, state: 'failed', why: 'the implementer returned nothing' }
  if (impl.status !== 'pr') return { key: u.key, state: impl.status, impl }
  let head = impl.head
  let reviewRounds = 0
  let finishAttempts = 0
  let earlier = []
  const history = []
  for (;;) {
    reviewRounds += 1
    const rev = await agent(reviewPrompt(u, impl, head, reviewRounds, earlier), {
      label: `review:${u.key}#${reviewRounds}`, phase: 'Review', schema: REVIEW, model: 'opus', agentType: 'pr-review-reviewer',
    })
    if (!rev) return { key: u.key, state: 'failed', why: 'the reviewer returned nothing', impl, head, history }
    const blocking = rev.findings.filter((f) => f.severity !== 'NIT')
    history.push({ round: reviewRounds, head, blocking: blocking.length, nits: rev.findings.length - blocking.length })
    if (blocking.length > 0) {
      if (reviewRounds >= 5) return { key: u.key, state: 'stopped', why: 'five review rounds without a clean verdict', impl, head, findings: blocking, history }
      earlier = earlier.concat(blocking)
      const fix = await agent(fixPrompt(u, impl, head, 'review', blocking, reviewRounds), {
        label: `fix:${u.key}#${reviewRounds}`, phase: 'Fix', schema: FIX, model: 'opus', isolation: 'worktree',
      })
      if (!fix) return { key: u.key, state: 'failed', why: 'the fixer returned nothing', impl, head, history }
      head = fix.head
      continue
    }
    const nits = rev.findings.filter((f) => f.severity === 'NIT')
    const fin = await agent(finishPrompt(u, impl, head, rev.verdict), { label: `finish:${u.key}`, phase: 'Finish', schema: FIN, model: 'opus' })
    if (!fin) return { key: u.key, state: 'failed', why: 'the finisher returned nothing', impl, head, history, nits }
    if (fin.merged) return { key: u.key, state: 'merged', impl, head, mergeSha: fin.mergeSha, platformRun: fin.platformRun, nits, history }
    finishAttempts += 1
    if (finishAttempts > 2 || fin.reason === 'checks-pending' || fin.reason === 'head-moved') {
      return { key: u.key, state: 'stopped', why: `not merged: ${fin.reason}`, details: fin.details, impl, head, nits, history }
    }
    const fix = await agent(fixPrompt(u, impl, head, fin.reason === 'conflict' ? 'conflict' : 'checks', { reason: fin.reason, details: fin.details }, reviewRounds), {
      label: `fix:${u.key}:${fin.reason}`, phase: 'Fix', schema: FIX, model: 'opus', isolation: 'worktree',
    })
    if (!fix) return { key: u.key, state: 'failed', why: 'the fixer returned nothing', impl, head, history }
    head = fix.head
  }
}

const results = await parallel(
  lanes.map((lane) => async () => {
    const done = []
    for (const u of lane) {
      const r = await runUnit(u).catch((e) => ({ key: u.key, state: 'failed', why: String(e && e.message) }))
      done.push(r)
      log(`${u.key}: ${r.state}${r.mergeSha ? ' ' + r.mergeSha.slice(0, 9) : ''}${r.why ? ' (' + r.why + ')' : ''}`)
      if (r.state !== 'merged' && r.state !== 'closed') {
        const left = lane.slice(lane.indexOf(u) + 1).map((x) => x.key)
        if (left.length) log(`lane stops after ${u.key}; not started: ${left.join(', ')}`)
        done.push(...left.map((k) => ({ key: k, state: 'not-started' })))
        break
      }
    }
    return done
  }),
)
return results
