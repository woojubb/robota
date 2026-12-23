---
'@robota-sdk/agent-framework': patch
---

A turn that ends in a provider error records what its answered calls spent, with the call that failed counted as an unpriced part of the cost, so usage reports and a goal's result no longer read a paid run as free. The session emits that turn's `error` once its record is complete, as it does `complete` and `interrupted`.
