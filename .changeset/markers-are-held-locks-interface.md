---
'@robota-sdk/agent-interface': patch
---

The session store contract states a lease as two holders of one writer marker: the lender holds it, the process given the nonce claims the id by holding it too, and `ISessionLease.end()` lets the lender's hold go without taking the id from a borrower that still runs. No type changed.
