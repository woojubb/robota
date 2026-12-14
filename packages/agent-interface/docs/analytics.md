# @robota-sdk/agent-interface/analytics

The usage and run-trace contracts of the Robota SDK: how many tokens a turn used, what it cost,
which execution unit, model, provider and product surface it is attributed to, the per-turn
timeline a trace view renders, and the cross-session personal-usage report.

This subpath contains type declarations only, with no classes and no runtime code. It declares the
shape of a measurement; it measures nothing and decides no policy. It has no dependencies at all,
not even `@robota-sdk/agent-core`.

## Usage

A surface that shows the cost of a turn reads an `IUsageSnapshot`:

```ts
import type { IUsageSnapshot } from '@robota-sdk/agent-interface/analytics';

function formatUsage(usage: IUsageSnapshot): string {
  const { cost: total } = usage;
  const cost =
    total.status === 'unknown'
      ? 'cost unknown'
      : `${total.status === 'estimated' ? '~' : ''}$${(total.amountMicroUsd / 1_000_000).toFixed(4)}`;
  const context =
    usage.contextUsedPercentage === undefined
      ? `${usage.contextUsedTokens} tokens of context`
      : `${usage.contextUsedPercentage}% of context`;
  return `${usage.totalTokens} tokens, ${context}, ${cost}`;
}
```

`contextMaxTokens` and `contextUsedPercentage` are present together and absent when the session had no
known context window; a surface then shows `contextUsedTokens` alone.

A cost's `status` states confidence in the number, not success or failure: an unpriced model is
`unknown` and has no amount, a cost computed from a local price table is `estimated`, and a charge
the provider stated is `billed`. The amount is an integer number of micro-USD, and `unpriced` counts
the parts a total left out.

## What it defines

| Family                     | Main types                                                                                                                                                                                  |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Per-turn usage             | `IUsageSnapshot`, `IUsageSource`, `IUsageObservation`, `IUsageModelShare`, `TUsageSurface`, `TUsageCost`, `TUsageCallUsage`                                                                 |
| Per-session report         | `IUsageBySourceReport`, `IUsageSourceTotals`, `IRunTraceTurn`, `IRunTraceSpan`, `ISpanEntry`                                                                                                |
| Live prompt trace          | `ILivePromptTraceBatch`, `ILivePromptTimingTotals`, `ILivePromptDurationTotal`, `ILivePromptQueueSummary`, `IProviderCallTraceEntry`, `IToolBodyTraceEntry`, `IToolPermissionDecisionEntry` |
| Opt-in live content        | `ILivePromptContentPolicy`, `ILivePromptContentBatch`, `ILivePromptContentItem`, `ILivePromptContentToolRef`, `TLivePromptContentKind`, `TLivePromptContentOmitted`                         |
| Personal usage (7/30 days) | `IPersonalUsageRequest`, `IPersonalUsageReport`, `IPersonalUsageTotals`, `IPersonalUsageDay`, `IPersonalUsageDimension`, `IPersonalUsageActivity`, `IPersonalUsageCoverage`                 |

Usage, trace and personal-usage types carry counts, timings, identifiers and attribution only.
Prompt, response, file path and tool payload text never appear in them.

Prompt, response and tool text is a separate, opt-in contract. A host states what it wants
captured in an `ILivePromptContentPolicy`, and the text arrives in its own
`ILivePromptContentBatch`, joined to the content-free trace only by the prompt's trace and span
IDs. A consumer that never asks for content never holds any.

## Where it sits

- Depends on nothing.
- `@robota-sdk/agent-framework` records usage observations and the live prompt trace (and, when
  a host opts in, live content) as a turn runs.
- `@robota-sdk/agent-session-analytics` assembles reports: `summarizeUsageBySource` returns an
  `IUsageBySourceReport`, `summarizePersonalUsage` returns an `IPersonalUsageReport`.
- `@robota-sdk/agent-transport` carries usage reports in its wire messages, and transports such as
  `@robota-sdk/agent-transport/ws` tag the turns they accept with a `TUsageSurface`.
- `@robota-sdk/agent-ui-terminal` renders per-turn usage.
- `@robota-sdk/agent-interface/session` names `IUsageSnapshot` and `TUsageSurface` in its turn and
  submit contracts.

## Documentation

- [`SPEC.md`](./SPEC.md) — the contract, the boundaries, and why this subpath has no
  dependencies.
