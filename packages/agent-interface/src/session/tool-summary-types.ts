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
   * Whether the tool call body actually ran and returned a result (`'executed'`), or was
   * never dispatched — denied by a permission rule, invalid arguments, etc. (`'not-executed'`).
   * Absent means the outcome is unknown (legacy construction or external test fixture).
   */
  outcome?: 'executed' | 'not-executed';
}
