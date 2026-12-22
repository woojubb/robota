/**
 * Leaf type module for {@link IToolSummary}.
 *
 * Split out of `session-contracts.ts` so `turn-contracts.ts` can depend on this type without
 * importing back from `session-contracts.ts` (which imports `IExecutionResult`/`TTurnSource` from
 * `turn-contracts.ts`) — that would create an import cycle between the two.
 */
export interface IToolSummary {
  name: string;
  args: string;
  /**
   * How far the call got. `'executed'`: the tool body ran and succeeded. `'failed'`: the body
   * started and then failed — it timed out, was interrupted, threw, or reported an error — so
   * it may have had effects. `'not-executed'`: it never started — denied by a permission rule or a
   * hook, unknown tool, invalid arguments, or skipped. Absent means the outcome is unknown
   * (legacy construction or external test fixture).
   */
  outcome?: 'executed' | 'failed' | 'not-executed';
}
