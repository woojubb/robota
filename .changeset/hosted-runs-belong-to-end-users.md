---
'@robota-sdk/agent-platform': minor
---

A run or an answer refused with `quota_exceeded` names the limit in `reason` (`LIMIT_REASONS`), and carries `resetsAt` when it is a limit of the day, so a caller can tell trying again shortly from coming back later. `PlatformApiError` has both. `IAdmissionPolicy.check` returns an `IRefusal` (`reason`, `message`, `resetsAt`) instead of a message.
