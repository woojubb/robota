---
'@robota-sdk/agent-framework': minor
---

The session title, the advisor and the auto-mode classifier ask through the session's side-call port, and the session records each side call from its observation as one pair of usage records, priced from what the route reported (a charge the advisor's route states is recorded as the cost). Changed: `generateSessionName(provider, firstMessage, options)` is now `generateSessionName(sideCall, provider, firstMessage, options)`; `createModelPermissionClassifier(provider, options)` is now `createModelPermissionClassifier(options)`; `IAdvisorConsultRequest.recordUsage` and `IAdvisorSessionAccess.recordUsage` are now `sideCall`; `sessionAdvisorAccess` takes no usage callback. Removed: the `onUsageRecorded` option of `createSession` and `InteractiveSession`, and the title's own usage pricing. Usage the advisor reports is now counted only when its adapter attested it.
