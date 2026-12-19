---
'@robota-sdk/agent-platform': minor
---

A run or an answer refused with `quota_exceeded` names the limit in `reason` (`LIMIT_REASONS`), and carries `resetsAt` when it is a limit of the day, so a caller can tell trying again shortly from coming back later. `PlatformApiError` has both. `IAdmissionPolicy.check` returns an `IRefusal` (`reason`, `message`, `resetsAt`) instead of a message.

A run may carry `endUserId`, an opaque id for the person a project runs it for. It is part of the submission and shown in the run, but not in its events; only a run for the same end user can be continued, and any other is refused like an unknown one. `GET /v1/end-users/:endUserId/usage` tells what one of them used today; the rows are dropped after two days. A record store implements `dropPersonalDaysBefore` in place of `dropOwnedDaysBefore`.
