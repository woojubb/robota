---
'@robota-sdk/agent-product': minor
---

`assembleProduct` now passes a managed-run provider through to the session options instead of refusing it, since the session admits a managed turn only through the durable execution journal. It still refuses when the session options supply a different provider than the managed one the profile resolved, so a managed provider is never silently replaced, and for a pre-built session, whose options carry only a model-step provider.
