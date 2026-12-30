# Decide and resume each application tool

For `agent.run@1`, persist each caller tool result under its call ID before assembling the answer. An MCP call that asks for permission takes an approval decision from your application. The service executes an approved call. See the [capability examples](../src/console/guides.ts). Store the terminal result before scheduling cleanup. Applications own approval, storage, retention and billing policies.

Run the [application example](../src/console/examples/application-tools.ts) locally with Node 22.13 or later. The [return and booking cases](../src/console/examples/application-tools.test.ts) reopen a private SQLite file. The [library case](../src/console/examples/application-tools-client.test.ts) drops both HTTP responses after a real local gateway accepts a renewal answer. No external credentials are needed.

```sh
pnpm --filter robota-agent-server exec vitest run application-tools
```

1. Resolve the project, run and opaque `endUserId` from the authenticated session and the original app record. Authorize access on every request. Call `resume` for the observed action. The app validates each target and chooses review, explicit automatic permission or refusal within its policy. Include the resource, connection and policy revisions in `version`. Change it even when a setting is restored.
2. For `waiting`, show the matching operation for each ticket. Accept one decision at a time from the authorized reviewer. The ticket identifies the question. It grants no permission. Keep settings, raw records and tickets private. The example waits for all decisions before starting work.
3. Recheck permission and the expected version at the destination. Save a unique operation key before sending. If a call throws or returns `unknown`, resume without the old button reply. Look up that key until the service confirms the outcome. Never turn missing evidence into failure or retry the write. Concurrent updates require a fresh read.
4. Send the saved batch only for the same live action. The SDK can repeat the same POST once after transport loss and check the run for progress. A later `resume` reads the run first. If it advanced, follow the new state. After cancellation, expiry or a stale decision, stop dispatch and reconcile outstanding operations separately. Cancellation cannot undo a committed write.

| Local observation                                                                                    | Entry sent for that call                                                                                                                                                                         |
| ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Function approved, execution pending or uncertain                                                    | Hold the batch.                                                                                                                                                                                  |
| Function completed                                                                                   | `{ toolCallId, output }` with the confirmed result.                                                                                                                                              |
| Reviewer declined, review timed out, call cancelled, policy refused or execution failed definitively | `{ toolCallId, output: { status }, isError: true }` while the action is live. The example uses `declined`, `expired`, `cancelled`, `blocked` and `failed` respectively. A refusal ends the call. |
| A call with `server`                                                                                 | `{ toolCallId, approve }`, with an optional safe reason for refusal. Console performs approved MCP calls.                                                                                        |

These labels are application data. The wire format stays the same. For synchronous local writes, use the [caller transaction](../../../packages/agent-platform/README.md#avoid-duplicate-effects-after-restart) with `host.ready`. Put asynchronous work outside that transaction.
