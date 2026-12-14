---
'@robota-sdk/agent-framework': minor
'@robota-sdk/agent-product': minor
---

The `/cost budget` subcommand and the monthly figure behind it are removed, since nothing enforced the figure. `agent-framework` no longer exports `ICommandCostBudget` or `ICommandCostBudgetAdapter`, and `ICommandHostAdapters` no longer has `costBudget`. `/cost` takes no arguments and answers any argument with its usage.
