# Roundtable topology: paid comparison and decision

**Decision.** On coding tasks where one agent fails some trials, a roundtable of an author and a read-only reviewer
speaking in fixed order (author, reviewer, author) is the recommended topology. By the rule posted before the first
counted call, the **round-robin** arm is **justified**: it passed 8 of 10 counted trials against the single agent's
5 of 10, a total gain of 3 with no task worse, at a settled-cost ratio of 2.29 and a wall-latency ratio of 2.02, both
under the threshold of 3. The **AI-selector** arm is **inconclusive**: 6 of 10, a gain of 1 below the required 2,
one task worse, at ratios of 2.65 and 2.38. The single agent stays the default for tasks it already solves, where the
delegation comparison (`research/delegation-topology/`) found that extra agents only add cost; the gain here rests on
one of the two tasks and five trials per arm (see Limits).

## Question

On coding tasks where one agent fails some trials, does a roundtable of two agents (an author who changes the files
and a read-only reviewer) pass more trials than one agent, at a cost and latency that justify the difference, with
the next speaker chosen in fixed order or by an AI selector?

## Method

- **Revision.** Every trial ran from a worker image built from a clean export of revision `88ed6c630d` (built again
  from the same export when the run resumed), checked free of solutions, verifiers and credential-like files before
  the first trial. The revision holds the roundtable arms, the per-role routes and the per-trial deadline flag.
- **Arms.** _Control_: one agent with the baseline file tools. _Round-robin_: `roundRobin()` seats an author with the
  same file tools, a reviewer with read tools only, then the author again (three participant turns). _AI selector_:
  `runtimeSelector`, an agent with one decision tool, names the next speaker or finishes within the same three-turn
  bound; it sees what was said, never the files. Each participant is an agent session seated with
  `sessionParticipant`. All arms share the worker, the host relay, the verifier, the scoring and the per-trial cap of
  20 calls; the harness is described in `examples/capabilities/agent-eval/README.md` (sections "Headroom tasks",
  "Roundtable arms" and "Paid-run driver").
- **Tasks, chosen by calibration.** The six repository tasks of the delegation comparison leave no headroom (one agent
  passed every trial), so eleven harder synthetic tasks were frozen, each with a hidden verifier, solved and broken
  controls and its own digest. Before calibrating, the rule kept a task when one agent passed some but not all of 4
  counted trials. Calibration 1 (eight tasks, revision `099bb57e9f`): seven passed 4 of 4, path globs passed 1 of 4.
  Calibration 2 (three more, revision `0b9046354d`): two passed 4 of 4, JSON Patch passed 1 of 4. The comparison
  runs on those two, `glob` and `json-patch`; a third batch was not run because nine of eleven fully specified tasks
  were solved in every trial. To make up for two tasks instead of three, each task and arm got 5 counted rounds (the
  rule's minimum is 3). The single agent's calibration trials took 45.6–197.5 s.
- **Order.** One smoke trial per arm on `glob` (not counted), then 5 rounds over both tasks, the arm order rotating by
  task and round: 3 smoke and 30 counted trials.
- **Caps.** Per trial, 20 calls and a deadline of 1200 s for every arm; for the run, 700 calls and US$5, fixed in the
  ledger header. Each paid call reserved its worst case before it was sent and was settled from the provider's
  generation record, which had to name the pinned provider and model.
- **Model and route.** One pinned model snapshot on one provider route for every role, the same as in both
  calibrations, with the ledger basis at the highest listed rates. They appear as configuration data in
  `paid-run/run-config.json` and in `config` of `paid-run/summary.json`.
- **Decision rule.** Posted on the tracker and approved by the independent reviewer before the first counted call,
  then amended once before the rerun (both URLs are in `paid-run/run-config.json`). Applied to each roundtable arm
  against the control over the counted trials: _justified_ when the total pass gain is at least 2, no task is worse,
  and both total ratios (settled cost and wall latency, roundtable over control) are known and at most 3; _not
  justified_ when there is no total gain, or a known ratio is above 3 with a gain below 2; otherwise _inconclusive_,
  and always when a task and arm has fewer than 3 counted trials. Smoke trials and infrastructure stops are not
  counted (a stopped trial is replaced by one recovery trial); every other non-pass counts as a failure. The
  reviewer's approval and the selector's decisions are data, never the verdict.

## The halted first attempt

The first attempt (revision `871b45fa68`, evidence in `halted-attempt/`) stopped after 6 of 33 slots. An AI-selector
trial on `json-patch` reached the per-trial deadline of 360 s, carried over from the single-agent baseline, while the
reviewer's call was in flight; the relay aborted that call, it had no answer, and the spend gate stopped the run as
designed. Its roundtable trials took 250–350 s, against 45.6–197.5 s for the single agent in the calibrations: at
360 s the deadline would have ended roundtable trials on the harness's per-call accounting rather than on the
agents' work, against the roundtable arms only. The amendment raised the deadline to 1200 s for every arm and changed
nothing else; the whole plan ran again from an empty evidence folder at a revision with the deadline flag. None of the
halted attempt's trials count. It committed US$0.337317 (US$0.320702 settled, plus the unanswered call kept at its
US$0.016615 reservation).

## Result

The rerun closed all 33 slots. The spend gate stopped it once, after 22 slots: a selector call's generation record did
not yet confirm the provider when the relay checked, so the gate stopped the run rather than settle it unconfirmed.
The run was resumed with `--resume --reconcile`: that call was settled at its reservation (US$0.011511, its worst
case; it belongs to the stopped trial, so it appears only in the cost bound), and the stopped AI-selector trial on
`glob` was replaced by one recovery trial in the same slot, which passed. Nothing else needed recovery.

**Totals over the 30 counted trials**

| Measure                       | Single agent | Round-robin | AI selector |
| ----------------------------- | ------------ | ----------- | ----------- |
| Passes                        | 5 of 10      | 8 of 10     | 6 of 10     |
| Wall time                     | 1,707.6 s    | 3,453.8 s   | 4,069.1 s   |
| Upstream latency (model time) | 828.5 s      | 1,908.5 s   | 2,250.7 s   |
| Calls                         | 78           | 140         | 167         |
| Prompt tokens                 | 337,791      | 778,116     | 694,016     |
| Completion tokens             | 184,175      | 426,063     | 500,266     |
| Settled cost                  | US$0.255314  | US$0.584482 | US$0.676283 |
| Cost ratio to single agent    |              | 2.29        | 2.65        |
| Wall ratio to single agent    |              | 2.02        | 2.38        |
| Calls without a receipt       | 0            | 0           | 0           |
| Trials with unknown cost      | 0            | 0           | 0           |

Per trial, the single agent averaged 7.8 calls, 171 s and US$0.0255; round-robin 14.0 calls, 345 s and US$0.0584; the
AI selector 16.7 calls, 407 s and US$0.0676. Single-agent trials took 108–208 s, roundtable trials 245–559 s, all far
inside the 1200 s deadline.

**By task** (single agent / round-robin / AI selector)

| Task         | Passes          | Wall time (s)       | Calls        | Settled cost (US$)             |
| ------------ | --------------- | ------------------- | ------------ | ------------------------------ |
| `glob`       | 5/5 · 5/5 · 4/5 | 785 / 1,657 / 2,065 | 36 / 65 / 85 | 0.116480 / 0.287182 / 0.359905 |
| `json-patch` | 0/5 · 3/5 · 2/5 | 923 / 1,797 / 2,004 | 42 / 75 / 82 | 0.138834 / 0.297300 / 0.316378 |

The whole gain is on `json-patch`, where the single agent failed every trial. On `glob` the single agent passed all
five, so that task showed no headroom in this run although it passed 1 of 4 in calibration; there the round-robin arm
tied it and the AI selector lost one trial.

**By role**

| Arm         | Role     | Calls | Prompt tokens | Completion tokens | Upstream latency |
| ----------- | -------- | ----- | ------------- | ----------------- | ---------------- |
| round-robin | author   | 108   | 654,006       | 266,660           | 1,197.8 s        |
| round-robin | reviewer | 32    | 124,110       | 159,403           | 710.7 s          |
| AI selector | author   | 102   | 502,786       | 295,997           | 1,321.5 s        |
| AI selector | reviewer | 35    | 148,244       | 198,778           | 876.6 s          |
| AI selector | selector | 30    | 42,986        | 5,491             | 52.6 s           |

In round-robin, the reviewer made 23% of the calls but 37% of the completion tokens and model time. The selector
itself was cheap (52.6 s of model time in all); the AI-selector arm's author and reviewer produced more completion
tokens than round-robin's (295,997 and 198,778 against 266,660 and 159,403). No reviewer request was refused; each
arm's one refused author request is the call past a trial's cap.

**How the conversations ran** (counted trials)

- Round-robin: 9 of 10 ran author, reviewer, author to the three-turn bound; one (`json-patch`) reached the 20-call
  cap in the author's second turn.
- AI selector: the selector ended on the reviewer in 7 of 10 (author, reviewer, reviewer in 4; author, author,
  reviewer in 3), so in those trials no author turn followed the last review. It chose author, reviewer, author once,
  finished after author and reviewer once (when the reviewer approved, a pass), and once chose the author for all
  three turns, reaching the call cap in the third before the reviewer spoke.

**Failed trials.** Single agent: five verifier failures, all on `json-patch`. Round-robin: on `json-patch`, one
verifier failure and the trial that reached the call cap (scored `not-completed` and `call-cap`). AI selector: on
`json-patch`, two verifier failures and the trial that reached the call cap; on `glob`, one trial that left a file the
task does not allow (`unexpected-files`). Every one stays in the denominator as the rule requires.

**Smoke trials.** All three passed: the single agent in 7 calls for US$0.020345, round-robin in 11 for US$0.069022,
the AI selector in 13 for US$0.061615.

## Cost bound

The rerun, smoke and stopped trials included, settled **US$1.714588** over 427 calls against the US$5 ceiling and the
700-call cap (counted trials US$1.516079, smoke US$0.150982, the stopped trial US$0.036016, and the reconciled call
at its reservation, US$0.011511). Every other call settled from its generation record; at the end nothing was
reserved or unsettled. These are the provider records' figures, not a reconciled invoice. With both calibrations
(US$0.514705), the halted attempt (US$0.337317) and the smoke below (US$0.042086), the comparison cost
**US$2.608696** in all.

## Cleanup and leaks

The driver's end-of-run checks found no container, image, network or volume added, the working directory and every
trial folder removed; its leak scan of 38 evidence files found no match. Checked again
independently after the run: no container, image, network or volume was created in the run window, no trial or
working folder remained under the base directory, and no file of any evidence folder in this report contains the
credential value.

## Two-remote-provider smoke

Reported, not part of the rule. One round-robin roundtable on `csv` (a smoke and a counted trial) with the author on
the comparison's model and route and the reviewer on another vendor's model, both through the same gateway
(`--role-routes`, evidence in `smoke/`). The ledger header pinned both routes; the relay held the reviewer to its
route's model and forced fields, and the gate settled each receipt against the route of the model its request named,
stopping on any request no route serves or any record naming another provider or model. **It passed:** both
conversations ran author, reviewer, author to the three-turn bound, all 19 calls (14 author, 5 reviewer) settled
against their own route with no stop, and cleanup was clean (the driver's checks, its leak scan, and the same
independent check as above). The verifier passed both trials. It settled US$0.042086. The run's decision object for
the round-robin arm is not a result: with no control arm it compares with the earlier baseline's shape, which this
run does not have, and reports inconclusive by construction.

## Limits

- **Small sample, one task.** Five counted trials per task and arm. The gain is 3 of 5 against 0 of 5 on
  `json-patch`; if the two arms were equally good, a split at least this lopsided would occur about one time in
  twelve (one-sided exact test). The rule's fixed thresholds, not a significance test, decide the outcome, and they
  were set before any counted call.
- **Headroom is unstable.** `glob` passed 1 of 4 single-agent trials in calibration and 5 of 5 here; `json-patch`
  passed 1 of 4 and 0 of 5. Which tasks one agent fails cannot be told from the task text: it had to be measured, and
  a measurement of four trials did not hold for one of the two tasks.
- One model snapshot on one provider route for every role, two synthetic tasks, and a three-turn bound. A different
  model for the reviewer, more turns or a different selector prompt may change the AI selector's result; this run
  does not show why it chose as it did, only that it rarely gave the author a turn after a review.
- Wall time includes each call's accounting (the relay waits for the generation record before releasing the reply)
  and the container and verifier time all arms share, so the arm with more calls carries more of it; the
  upstream-only ratios are 2.30 (round-robin) and 2.72 (AI selector), also under 3.
- Trials ran serially and kept provider-side cache effects; the costs are not cold-cache prices.
- Model transcripts are not kept; the observations hold measures, not content, so whether a reviewer's comments
  were right is not recorded.

## Layout

- `paid-run/`: the comparison's evidence folder as the run wrote it (`summary.json`, `events.jsonl`, the hash-chained
  `ledger.jsonl`, `preflight.json` and one observation per trial in `observations/`), plus `run-config.json` (the
  launch flags, with host paths replaced) and `MANIFEST.json` (SHA-256 and size of each file).
- `calibration-1/`, `calibration-2/`: the two single-agent calibration runs that chose the tasks.
- `halted-attempt/`: the first comparison attempt, stopped at the 360 s deadline.
- `smoke/`: the two-remote-provider smoke.

Every folder has the same files. Running one again takes `pnpm --filter robota-capability-agent-eval coding:live`
with the flags in its `run-config.json`, from a clean checkout at its revision, with a container daemon and the base
images present. It needs the owner's credential and spends real money.
