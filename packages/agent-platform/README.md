# Agent Platform

This package provides the platform contract, client, ledger, and storage adapters. The behavior and design reasons are in [docs/SPEC.md](docs/SPEC.md).

## Retire a run ID before cleanup

Call `PlatformClient.retireRun(runId, originalSubmitBody)` before cancelling or deleting a run. It sends `POST /v1/runs/:runId/retire` with `{ "submission": <original PUT body> }` and returns `{ "present": boolean }`. `present` tells whether the run was in the ledger when the fence was written or checked. If absent, retirement creates no run. A late PUT to a retired ID receives `run_conflict`, including after the run is deleted. Ordinary DELETE without retirement still allows ID reuse.

The original body must fit the gateway's configured request-body limit. A rejected submission can still retire an absent ID. A present run is proved by its stored raw submission identity; older run records without that field use the original submission's normalized digest. If neither proves the run, the operation returns `run_conflict` and writes no fence. Retrying the same original body is safe even if capability availability or normalization defaults change. A different original body for the same retired ID is a conflict.

For callers that did not retain the original body, `retireRun(runId, { legacy: { capability, endUserId } })` checks a present run's capability and end-user ID. This form cannot distinguish two requests of the same capability and end user. Keep the original body for new submissions.

Permanent fences are limited to 100,000 IDs per project and 1,000,000 IDs per store by default. A deployment may set `Ledger`'s `maxRetiredIdsPerProject` and `maxRetiredIdsTotal`. At a cap, a new retirement returns `quota_exceeded` with reason `project-retired-ids` or `service-retired-ids`; retries of an existing fence still succeed. The caller must keep cleanup pending if it cannot establish a fence. Deleting a project clears its fences.

SQLite stores opened by this version migrate storage metadata from schema 1 to 2 and add a retired-run table. Older platform binaries refuse to reopen schema 2. Deploy the data host before callers that use retirement, and use a forward fix if rollback is needed. The optional raw submission identity on newly admitted runs is backward-compatible; serialized record and directory backup format versions remain unchanged. Directory backups exclude runs and fences, so restoring a directory backup into an empty run store does not preserve retired IDs.
