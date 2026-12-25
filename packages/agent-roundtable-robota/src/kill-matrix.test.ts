import { afterEach, describe, expect, it } from 'vitest';
import { clearRegisteredToolProfiles } from '@robota-sdk/agent-core';
import { World, type KillPlan } from './recovery-drill';
import {
  createIn,
  drive,
  expectRecovered,
  label,
  loadIn,
  plansFor,
  reference,
  transcript,
  type HostMode,
  scenarios,
  type MatrixScenario,
  type SettledEffect,
  type Reference,
} from './kill-matrix-harness';

afterEach(() => {
  clearRegisteredToolProfiles();
});

interface Recovered {
  /** Effects the host had to settle, by how. */
  settled: { effect: string; answer: 'value' | 'failure' }[];
}

/** Which recovery paths a set of cases exercised, so a matrix that stops reaching one says so. */
const nothingReached = () => ({
  parked: 0,
  refundedCalls: 0,
  retainedModelCalls: 0,
  retainedEffects: 0,
  /** A recovery was killed after it had killed once before. */
  twoKills: 0,
  /** The host settled a parked effect and the process died before the participant journaled it. */
  settledThenKilled: 0,
});
type Paths = ReturnType<typeof nothingReached>;

/**
 * Releases what the killed processes of a case still hold. Their hung operations fail, which lets the
 * conversation handles they left behind finish disposing and clear their lease timers; otherwise each
 * case would keep its whole dead process alive until the file ends.
 */
async function endCase(world: World): Promise<void> {
  world.teardown();
  await new Promise((resolve) => setImmediate(resolve));
}

/** One restart, or a chain of them: each generation but the last is killed by its plan. */
async function recover(
  scenario: MatrixScenario,
  ref: Reference,
  plans: readonly KillPlan[],
  mode: HostMode,
  reached: Paths,
): Promise<Recovered> {
  const world = new World();
  // Everything the host settled, in every generation, killed or not.
  const settled: SettledEffect[] = [];
  let gen = world.generation(plans[0]);
  let room = createIn(scenario, gen);
  let out = await drive(world, gen, room, mode, settled);
  expect(out.killed).toBe(true);
  if (settled.length > 0) reached.settledThenKilled++;
  for (const plan of [...plans.slice(1), undefined]) {
    // What the dead process left of its effects is all a restart may count on.
    const before = Object.fromEntries(world.effects);
    gen = world.generation(plan);
    room = await loadIn(scenario, gen);
    const settledBefore = settled.length;
    out = await drive(world, gen, room, mode, settled, (requests) => {
      // An effect that started without a result is never run again until the host settles it.
      for (const request of requests) {
        if (request.kind !== 'reconciliation') continue;
        const { effect } = (request.data as { parameters: { effect: string } }).parameters;
        expect(world.effects.get(effect) ?? 0).toBe(before[effect] ?? 0);
      }
    });
    // A second kill point past what recovery needs simply lets recovery finish.
    if (!out.killed) break;
    reached.twoKills++;
    if (settled.length > settledBefore) reached.settledThenKilled++;
  }
  if (out.killed) throw new Error('The final generation was killed');
  // Let the abandoned processes' leftovers be collected: a microtask-only chain never ends the job.
  await new Promise((resolve) => setImmediate(resolve));

  // Completed or not, the conversation ends as the uninterrupted one did.
  const counted = expectRecovered({ ref, world, room, result: out.result, settled });
  reached.refundedCalls += counted.refundedCalls;
  reached.retainedModelCalls += counted.retainedModelCalls;
  reached.retainedEffects += counted.retainedEffects;
  reached.parked += counted.parked;
  await room.dispose();
  await endCase(world);
  return { settled };
}

const references = new Map<MatrixScenario, Reference>(
  await Promise.all(
    scenarios.map(async (scenario) => [scenario, await reference(scenario)] as const),
  ),
);

/**
 * The full first x second product is behind `KILL_MATRIX_FULL=1` and fits the default worker heap.
 *
 * CI sweeps the recoveries of two kinds of first kill: three sampled ones spread over the run (every
 * other kill point of their recovery, plus the early ones below), and every first kill whose
 * recovery parks an effect that the host then settles. For the second kind the second kill is taken
 * at the recovery's first few writes and appends, where it reconciles, takes the host's answer and
 * hands it to the participant: a kill there leaves the host's answer committed while the
 * participant has not yet journaled it.
 */
const FULL = process.env.KILL_MATRIX_FULL === '1';
const EARLY_WRITES = 3;
const EARLY_APPENDS = 2;

/** The kill points of a recovery itself: what a restart writes and appends before it finishes. */
async function recoveryPoints(
  scenario: MatrixScenario,
  first: KillPlan,
  mode: HostMode,
): Promise<KillPlan[]> {
  const world = new World();
  const gen = world.generation(first);
  await drive(world, gen, createIn(scenario, gen), mode, []);
  const restart = world.generation();
  const resumed = await loadIn(scenario, restart);
  await drive(world, restart, resumed, mode, []);
  await resumed.dispose();
  await endCase(world);
  return plansFor(restart);
}

/** First kills spread over the run, each landing at a different stage of the conversation. */
function sampledFirstKills(plans: readonly KillPlan[]): Set<KillPlan> {
  return new Set([0.25, 0.5, 0.75].map((at) => plans[Math.floor(plans.length * at)]!));
}

const early = (plan: KillPlan): boolean =>
  plan.at === 'commit' ? plan.n < EARLY_WRITES : plan.k < EARLY_APPENDS;

/** Kills the recovery of one first kill at each of its own points, under one host answer. */
async function sweepSecondKills(
  scenario: MatrixScenario,
  ref: Reference,
  first: KillPlan,
  mode: HostMode,
  breadth: 'all' | 'alternate' | 'early',
  reached: Paths,
): Promise<void> {
  const points = await recoveryPoints(scenario, first, mode);
  for (const [index, second] of points.entries()) {
    const wanted =
      breadth === 'all' || early(second) || (breadth === 'alternate' && index % 2 === 0);
    if (wanted) await recover(scenario, ref, [first, second], mode, reached);
  }
}

/** One case of the matrix: a first kill, and for some of them every second kill of its recovery. */
async function killAt(
  scenario: MatrixScenario,
  ref: Reference,
  plan: KillPlan,
  sampled: boolean,
  reached: Paths,
): Promise<void> {
  const value = await recover(scenario, ref, [plan], 'value', reached);
  // Where the host had to settle an effect, it can also say the effect failed.
  const settles = value.settled.length > 0;
  if (settles) await recover(scenario, ref, [plan], 'failure', reached);
  if (!FULL && !settles && !sampled) return;
  const breadth = FULL ? 'all' : sampled ? 'alternate' : 'early';
  await sweepSecondKills(scenario, ref, plan, 'value', breadth, reached);
  // What the failure answer writes can differ from a value's, so its kill points are its own.
  if (settles) await sweepSecondKills(scenario, ref, plan, 'failure', breadth, reached);
}

describe.each(scenarios.map((scenario) => [scenario.name, scenario] as const))(
  'kill matrix: %s',
  (_name, scenario) => {
    const ref = references.get(scenario)!;
    const plans = plansFor(ref);
    const sampled = sampledFirstKills(plans);

    it('has kill points to sweep', () => {
      expect(ref.writes).toBeGreaterThan(2);
      expect(ref.appends).toBeGreaterThan(2);
    });

    it.each(plans.map((plan) => [label(plan), plan] as const))(
      'recovers a process killed %s, and the recovery killed again',
      async (_label, plan) => {
        await killAt(scenario, ref, plan, sampled.has(plan), nothingReached());
      },
      // The full product outlasts the shared bound.
      FULL ? 900_000 : undefined,
    );
  },
);

describe('kill matrix: coverage', () => {
  it('reaches every recovery path the adapter classifies, and their combinations', async () => {
    // Runs the matrix's own cases until each path was seen, so it needs no other test to run first.
    const reached = nothingReached();
    const unreached = (): boolean => Object.values(reached).includes(0);
    for (const scenario of scenarios) {
      const ref = references.get(scenario)!;
      const plans = plansFor(ref);
      const sampled = sampledFirstKills(plans);
      for (const plan of plans) {
        if (unreached()) await killAt(scenario, ref, plan, sampled.has(plan), reached);
      }
    }
    expect(reached.parked).toBeGreaterThan(0);
    expect(reached.refundedCalls).toBeGreaterThan(0);
    expect(reached.retainedModelCalls).toBeGreaterThan(0);
    expect(reached.retainedEffects).toBeGreaterThan(0);
    expect(reached.twoKills).toBeGreaterThan(0);
    expect(reached.settledThenKilled).toBeGreaterThan(0);
  });
});
