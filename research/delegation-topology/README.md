# Delegation topology: paid comparison and decision

**Decision.** On coding tasks that one agent already solves, bounded implementation and review delegation does not
justify its cost. A single agent stays the default topology; delegation stays available as an explicit mechanism and
is not made a default. By the rule posted before the first call, the outcome is **not justified**: there is no total
pass gain (delegation passed 17 of 18 counted trials, the single agent 18 of 18), and the settled-cost ratio is 4.61,
above the threshold of 3.

## Question

Does a parent that hands implementation and review to child agents pass more tasks than one agent, at a cost and
latency that justify the difference?

## Method

- **Revision.** Every trial ran from one worker image built from a clean export of revision `8ce8baa5c1`, checked
  free of solutions, verifiers and credential-like files before the first trial.
- **Arms.** Delegation: a parent with read tools and the subagent command and no write tool, an implementer with the
  file tools, and a read-only reviewer, with at most three child jobs. Control: one agent with the same file tools.
  Both arms share the worker, the host relay, the verifier and the scoring; the harness is described in
  `examples/capabilities/agent-eval/README.md` (sections "Delegation arm" and "Paid-run driver").
- **Tasks.** Six synthetic repository tasks: navigation, bug repair, feature, multi-file change, test diagnosis and a
  repository fix. A pass needs the verifier to succeed, protected files unchanged, no unexpected files, a completed
  response and actual tool use; the reviewer's approval is data, not the verdict.
- **Order.** One smoke trial per arm (not counted), then three rounds over the six tasks, the first arm alternating by
  task and by round: 36 counted trials.
- **Caps.** An equal cap of 20 calls per trial for both arms; 800 calls and US$2 for the whole run, fixed in the
  ledger header. Each paid call reserved its worst case before it was sent and was settled from the provider's
  generation record, which had to name the pinned provider and model; the settled cost is the larger of the reply's
  and the record's.
- **Model and route.** One pinned model snapshot on one provider route, with the ledger basis equal to the listed
  rates. They appear as configuration data in `paid-run/run-config.json` and in `config` of `paid-run/summary.json`.
- **Decision rule.** Posted on the tracker and approved by the independent reviewer before the first call (its URL
  is in `run-config.json`). With a control arm: _justified_ when the total pass gain is at least 2, no task is worse,
  and both total ratios (settled cost and wall latency, delegation over control) are known and at most 3; _not
  justified_ when there is no total gain, or a known ratio is above 3 with a gain below 2; otherwise _inconclusive_.
  Smoke trials and infrastructure stops are not counted, and fewer than three counted trials for any task and arm
  makes the outcome inconclusive.

## Result

The run closed all 38 slots with no stop, no infrastructure recovery and no reconciliation.

**Totals over the 36 counted trials**

| Measure                       | Delegation  | Single agent | Ratio |
| ----------------------------- | ----------- | ------------ | ----- |
| Passes                        | 17 of 18    | 18 of 18     |       |
| Wall time                     | 3,275.7 s   | 1,120.6 s    | 2.92  |
| Upstream latency (model time) | 564.8 s     | 148.9 s      | 3.79  |
| Calls                         | 245         | 85           | 2.88  |
| Prompt tokens                 | 667,407     | 204,734      | 3.26  |
| Completion tokens             | 88,287      | 19,571       | 4.51  |
| Settled cost                  | US$0.166316 | US$0.036064  | 4.61  |
| Calls without a receipt       | 0           | 0            |       |
| Trials with unknown cost      | 0           | 0            |       |
| Failed or token-unknown calls | 0           | 0            |       |

Per trial, delegation averaged 13.6 calls, 182 s and US$0.0092; the single agent 4.7 calls, 62 s and US$0.0020.

**By task** (delegation / single agent)

| Task           | Passes    | Wall time (s) | Calls   | Settled cost (US$)  |
| -------------- | --------- | ------------- | ------- | ------------------- |
| navigation     | 3/3 · 3/3 | 515 / 154     | 40 / 12 | 0.017615 / 0.002128 |
| bug repair     | 3/3 · 3/3 | 518 / 179     | 39 / 14 | 0.025846 / 0.004371 |
| feature        | 3/3 · 3/3 | 453 / 158     | 33 / 12 | 0.023069 / 0.004603 |
| multi-file     | 3/3 · 3/3 | 562 / 195     | 43 / 15 | 0.025551 / 0.004549 |
| test diagnosis | 3/3 · 3/3 | 513 / 157     | 39 / 12 | 0.022986 / 0.003437 |
| repository fix | 2/3 · 3/3 | 715 / 278     | 51 / 20 | 0.051249 / 0.016976 |

**Delegation by role**

| Role        | Calls | Prompt tokens | Completion tokens | Upstream latency |
| ----------- | ----- | ------------- | ----------------- | ---------------- |
| parent      | 94    | 300,051       | 26,740            | 191.9 s          |
| implementer | 81    | 212,968       | 20,218            | 146.8 s          |
| reviewer    | 70    | 154,388       | 41,329            | 226.2 s          |

Coordination (the parent and the reviewer) took 164 of the 245 calls, 454,439 prompt and 68,069 completion tokens and
418.1 s of model time, plus 284.4 s of idle time between child jobs. Every delegation trial started exactly two child
jobs, an implementer and a reviewer: no trial used the revision job, no job was refused and no two jobs overlapped. The
review never led to a second implementation pass, so in these trials it added cost and time without changing an
outcome. Tokens by role for each task are in `byTask` of `paid-run/summary.json`.

**The failed trial.** The delegation repository fix in round 2 reached its 20-call cap before the parent finished:
20 calls were admitted and the next was refused. With no final report, the scorer also recorded `not-completed` and
`no-tools-used`. The trial stays in the denominator as the rule requires. Had it passed, the total pass difference
would be 0, still no gain, and the cost ratio would still be above 3, so the outcome depends neither on this trial nor
on the cap.

**Smoke trials.** Both passed: delegation in 13 calls for US$0.006503, the single agent in 4 calls for US$0.001931.

## Cost bound

The whole run, smoke trials included, settled **US$0.210814** over 347 calls against the US$2 ceiling and the
800-call cap (counted trials US$0.202380, smoke US$0.008434). Every call settled from its generation record; at the
end nothing was reserved or unsettled. This is the provider records' figure, not a reconciled invoice.

## Cleanup and leaks

The driver's end-of-run checks found no container, image, network or volume added, the working directory and every
trial folder removed, and no copy of the credential; its leak scan of 41 evidence files found no match. Checked again
independently after the run: no container, image, network or volume was created in the run window, no trial or
working folder remained under the base directory, and no file of the evidence folder contains the credential value.

## Against the earlier baseline

The pinned single-agent run in `baseline/` (older revision, five tasks) passed 15 of 15 measured outcomes. This run's
control arm, on the current revision and with the repository fix added, passed 18 of 18, so the revision gap the
baseline names is closed by a single-agent arm measured alongside delegation rather than by the old figures.

## Limits

- **No headroom.** Every single-agent trial passed, so delegation could not show a pass gain on these tasks. The
  result shows that the split does not pay on tasks one agent already solves; it says nothing about tasks too large
  for one agent's context or turn budget. Making delegation a default again needs evidence from such tasks, measured
  with this harness.
- Small synthetic tasks, one model snapshot on one provider route, and three counted trials per task and arm.
- Wall time includes each call's accounting (the relay waits for the generation record before releasing the reply),
  which is not retained separately, so the arm with more calls carries more of it; it also includes container and
  verifier time both arms share. The upstream-only ratio (3.79) excludes both. Neither ratio decides the outcome,
  which rests on the pass difference and the cost ratio.
- Serial child jobs were asked for in the parent's prompt, not enforced; no overlap was observed.
- Trials ran serially and kept provider-side cache effects; the costs are not cold-cache prices.
- Model transcripts are not kept; the observations hold measures, not content.

## Layout

- `paid-run/`: the evidence folder as the run wrote it (`summary.json`, `events.jsonl`, the hash-chained
  `ledger.jsonl`, `preflight.json` and one observation per trial in `observations/`), plus `run-config.json` (the
  launch flags, with host paths replaced) and `MANIFEST.json` (SHA-256 and size of each file).
- `baseline/`: the pinned earlier single-agent run.

Running it again takes `pnpm --filter robota-capability-agent-eval coding:live` with the flags in `run-config.json`,
from a clean checkout at the revision, with a container daemon and the base images present. It needs the owner's
credential and spends real money.
