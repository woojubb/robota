# Agent Platform

This package provides the platform contract, client, ledger, and storage adapters. The behavior and design reasons are in [docs/SPEC.md](docs/SPEC.md).

## Compose a host

Standalone and split gateways serve the API without a browser interface by default. Pass an
`assets` handler to mount your own files or [embed the optional console](../agent-platform-console/).
Set `clientName` for account mail and sign-in. Use `capabilityDetails` for public documentation
keyed by capability id. Capability descriptions and access checks stay authoritative.

## Check project access before submitting

`GET /v1/capabilities` describes the deployment. For project-specific options, call `GET /v1/project/capabilities` with the same bearer key your backend uses to submit runs, or call `client.projectCapabilities()`. The key selects the project. Keep the result private and fetch it again after a policy change.

Each capability reports executor availability in `available` and may describe its project-specific options in `access`. Missing `access` leaves permissions unknown. Check the submission response even after discovery. HTTP 403 `forbidden` can identify a restricted project option (`error.reason` equals `project_restricted`) or a feature disabled on this deployment (`deployment_disabled`). A suspended project receives HTTP 403 `project_suspended`. An invalid request still returns HTTP 400.

## Recover a run over HTTP v1

Open `#/docs/v1-recovery` in Console. The [HTTP example](src/__tests__/v1-recovery.test.ts) uses a temporary project, the public client, a local server and a confirmation capability supplied only by the test. The [durable caller example](src/caller/__tests__/caller.test.ts) exercises a lost submission and a lost answer. Run both from a checkout with workspace dependencies installed.

```sh
pnpm --filter ./packages/agent-platform exec vitest run src/__tests__/v1-recovery.test.ts src/caller/__tests__/caller.test.ts
```

Keep the project, run ID and exact original JSON in protected storage before sending anything. Send JSON with a project bearer key from your server. These requests use the example's `/v1/runs/recover-job` path.

| Request        | Body and recovery                                                                                                                                                                                                                                     |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PUT`          | `{"capability":"confirmed.add@1","request":{"add":4}}`. A new run returns 202. For a lost reply, repeat the same PUT within retention. A matching retry returns 200. After retention a missing run could start again, so reconcile any effects first. |
| `GET ?wait=20` | Observe `steps` and `status`. While queued or running, read again. On `requires_action`, use the current action ID and its expiry.                                                                                                                    |
| `POST /answer` | `{"actionId":"<action.id>","answer":{"ok":true}}`. Reuse the saved answer. After a lost reply or stale action, read again. Resend only if that exact action is still waiting.                                                                         |
| `POST /retire` | `{"submission":{"capability":"confirmed.add@1","request":{"add":4}}}`. A successful response permanently blocks later submissions. A lost reply is safe to repeat with that proof. If `present` is false, stop here.                                  |
| `POST /cancel` | Only to stop a run after an ownership check returned `present: true`. A running worker can still be stopping. Read until terminal.                                                                                                                    |
| `DELETE`       | After successful retirement and a durable copy of the terminal status, result or error and usage. Repeat after a lost reply or while `stopping` is positive. Deletion alone allows ID reuse.                                                          |

### Avoid duplicate effects after restart

For local writes, commit the effect and its receipt together. [The caller](src/caller/caller.ts) runs synchronous `carryOut` and `rows.keep` in one transaction. For external writes, persist the intent and an operation key before sending. Scope it to project, run, action and individual call. Recover a known receipt or query the external service by that key. Leave an unknown outcome pending for reconciliation. Never assume a lost reply means the write failed.

See the [hosted application example](../../apps/agent-server/docs/application-tools.md) for per-call decisions, asynchronous tools and recovery after a lost reply.

## Retire a run ID before cleanup

Use `PlatformClient.retireRun(runId, originalSubmitBody)` even when the initial response never arrived. Retiring an absent ID starts no run and protects against a delayed PUT. A retired ID stays blocked after deletion. If submission or retirement fails with `run_conflict`, **leave that run untouched**. Keep unresolved cleanup pending.

A PUT retry compares the normalized request. Retirement checks the original parsed fields, ignoring object key order. Adding a default such as `tools: []` can pass the first check and fail the second. Older records without the original identity use the normalized digest. The legacy proof `{ legacy: { capability, endUserId } }` cannot distinguish different requests for the same capability and user. Never fall back to it after a conflict.

The default PUT limit is 131,072 UTF-8 bytes. The compact wrapper `{"submission":...}` adds 15 bytes. Configure each upstream reader to admit that envelope on the retirement route, including when a deployment sets a custom submission limit.

### Respond to quota refusals

For `quota_exceeded`, inspect `error.reason` and `error.resetsAt`. Daily quotas supply a reset time. For `project-runs` or `deployment-runs`, wait for active runs to finish. An absent reset time alone does not mean a retry will help.

Each new retirement consumes a permanent record, including for an absent run. Count distinct retired IDs per project and alert the operator before approaching the configured cap. The defaults are 100,000 per project and 1,000,000 per store. Keep store totals private. On `project-retired-ids` or `service-retired-ids`, retain the original proof, pause new submissions that depend on cleanup and contact the operator. After checking storage headroom, the operator can raise the relevant `Ledger` option (`maxRetiredIdsPerProject` or `maxRetiredIdsTotal`) while retaining the same store. Retry pending proofs after capacity is restored. Existing proofs remain repeatable at the cap. Deleting a project clears its fences and destroys its data.

### Preserve retirement records during migration

SQLite stores opened by this version migrate storage metadata from schema 1 to 2 and add a retired-run table. Older platform binaries refuse to reopen schema 2. Deploy the data host before callers that use retirement, and use a forward fix if rollback is needed. The optional raw submission identity on newly admitted runs is backward-compatible. Serialized record and directory backup format versions remain unchanged. Directory backups exclude runs and fences, so restoring a directory backup into an empty run store does not preserve retired IDs.
