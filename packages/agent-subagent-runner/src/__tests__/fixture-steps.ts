/** The test's half of `fixtures/fixture-steps.mjs`: the steps a worker fixture announces. */
import type { TBackgroundTaskRunnerEvent } from '@robota-sdk/agent-executor';

const STEP_TOOL = 'fixture-step';

type TFixtureStep = Readonly<Record<string, unknown>>;

/** Reads the steps of one job, which is given `emit` as its own. */
export function followFixtureSteps() {
  const steps: TFixtureStep[] = [];
  const waiting = new Set<() => void>();
  const has = (expected: TFixtureStep): boolean =>
    steps.some((step) => Object.entries(expected).every(([key, value]) => step[key] === value));
  return {
    /** Every step so far, in the order the fixture took them. */
    steps: steps as readonly TFixtureStep[],
    emit: (event: TBackgroundTaskRunnerEvent): void => {
      if (event.type !== 'background_task_tool_start' || event.toolName !== STEP_TOOL) return;
      steps.push(JSON.parse(event.firstArg as string) as TFixtureStep);
      for (const look of [...waiting]) look();
    },
    /** Resolves once the fixture has taken a step with these members. */
    reached: (expected: TFixtureStep): Promise<void> =>
      new Promise((resolve) => {
        const look = (): void => {
          if (!has(expected)) return;
          waiting.delete(look);
          resolve();
        };
        waiting.add(look);
        look();
      }),
  };
}
