---
'@robota-sdk/agent-core': minor
---

A charge that is not tokens is priced per unit. `IModelPrice` gains `unitRates` (USD per unit, keyed by the adapter's own unit name), and `estimateCallCost` takes the counts of the units a call used: it includes count times rate in the one rounded sum, and a unit counted above zero with no usable rate leaves the cost unknown with the new reason `unit-unpriced` (a count that is not a whole number leaves it unknown with `usage-incomplete`). `TProviderCostUnknownReason` gains `unit-unpriced`, so a consumer that switches over the reasons must handle it. A stated model price (`options.models`) accepts `unitRates`.
