# Experimental host maintenance reservations

**Work in progress: do not deploy or use this contract to authorize a model change or stop a unit.**
The host currently persists only inert reservations and cancellation tombstones. Neither status
proves that a unit is idle, that its state is durable, or that any guest response is authentic. There
is no integrated freeze, stop, provider execution, or successful model-switch path for these records.
The ordinary provider-change instructions in the host bundle do not describe these experimental
constraints and must not be used to bypass them.

## Admin socket contract

The following routes are JSON over the host's existing operator-local Unix socket, under
`/v1/accounts/<account-id>/maintenance-operations/<operation-id>`. The operation ID is a lowercase
UUID v4 and is intended to match the associated provider-operation ID. The socket does not grant
end users access and must remain behind the platform's account authorization boundary.

| Request | Current behavior |
| --- | --- |
| `PUT` | Create a `prepared` reservation, or return the existing matching reservation or cancellation. |
| `GET` | Return the persisted reservation or cancellation, or `404` if no visible matching record exists. |
| `POST …/cancel` | Change a matching reservation to `cancelled`, or persist a matching cancellation even when prepare has not arrived. |

`PUT` and `POST …/cancel` require an exact JSON object with these four fields:

| Field | Meaning and validation |
| --- | --- |
| `accountCreatedAt` | UTC timestamp of the account incarnation; it must match the current account for a new record. |
| `expectedRevision` | The current provider revision, either a lowercase UUID v4 or `null`. |
| `containerId` | The complete 64-character lowercase hexadecimal container ID. |
| `processGeneration` | A lowercase UUID v4 supplied by the caller. |

The response's `result` contains those bindings plus `accountId`, `operationId`, `status`,
`createdAt`, and `updatedAt`. Existing records are immutable except for `prepared` to `cancelled`;
retrying the same operation and bindings returns the stored record, while different bindings are
rejected. In particular, a late prepare after a cancellation returns `cancelled`, not a new
reservation. A missing-record `404` alone does not prevent a delayed prepare from arriving.

A new reservation requires the account to be active, a matching `prepared` provider operation for
the same account incarnation, revision and operation ID, and a currently running unit whose full
container ID matches. At most one reservation may be prepared per account. The process generation
is only checked as a well-formed caller-supplied value; this implementation does not independently
attest that it identifies the running process. A replay of an existing reservation checks its
bindings, not the unit's current process generation.

A cancellation arriving first requires an existing account with the matching incarnation and
provider revision. It does not require an earlier provider operation or a currently running unit.
Creation is refused while a provider operation for that incarnation is running or requires recovery.
A cancelled record remains visible after account deletion, but a later account with the same ID
cannot treat a prior incarnation's record as its own. Cancellation is a terminal outcome only for
this maintenance record; it is not a provider-change completion receipt.

## Effects and limits

A prepared reservation blocks conflicting account mutation and provider operations, including
suspend, resume, upgrade, delete, backup and restore. For a pre-existing snapshot with a
cancellation tombstone and a provider operation requiring recovery, the host may restore the
previous provider; this exception does not permit a new candidate commit.
The cancellation of a reservation removes the pending reservation block, but **does not restore
legacy provider-change access**. Once any maintenance record exists for an account incarnation,
both direct legacy provider changes and execution of legacy durable provider operations are refused
for that incarnation until verified maintenance integration is implemented. Cancellation and replay
of already terminal provider receipts remain available where their own checks permit them.

Persisting the first maintenance record upgrades the shared `accounts.json` to format version 5.
The version applies to the whole host account store, not just the account that created the record.
Older host software that does not understand version 5 refuses the store; this work provides no
verified automatic downgrade or rollback procedure. It is unsafe to change the version by hand.

Version 5 writes require file and directory synchronization. If a write fails with uncertain
outcome, the host refuses further access to its in-memory account store until it is reopened and
its current file passes durability checks. This is a fail-closed response to uncertainty, not proof
that every storage device or power-loss scenario preserves the last acknowledged write.

Cancellation tombstones are retained in the shared store. No bounded retention, capacity limit, or
safe garbage-collection protocol has been defined. Removing tombstones or adding an arbitrary
expiry could allow a delayed request to be treated as new; neither is part of this implementation.

Before a future integration may use a reservation to change a model, it must independently address
host-to-guest response authenticity, account-state writer isolation, process generation and startup
identity, admission and durable checkpointing, durable stop fencing, restart recovery, and terminal
provider receipts. See [the guest trust-boundary review](../personal-agent/src/maintenance-security.md).
