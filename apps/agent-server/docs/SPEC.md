# agent-server

## Purpose

A hosted, multi-tenant server for Robota: a project holds keys, limits and usage, and an authenticated caller runs a Robota capability through a versioned HTTP contract. It is a composition root. Nothing in `packages/` depends on it, and it adds no behavior to the SDK; it supplies identity, admission, metering and recovery around SDK execution.

## Concepts

- **Project** is the unit of ownership and limits. **Principal** is who acts: the operator, or a project through one of its keys.
- **Capability** is a named, versioned kind of work (`agent.turn@1` first). It owns its request schema and what a unit of usage means. The platform admits, meters and recovers runs of any capability without knowing what they do.
- **Run** is an admitted, idempotent, durable instance of a capability, moving `queued`, `running`, then `succeeded`, `failed` or `cancelled`.
- **Usage** is the units a run consumed, `reported` by the provider or `unknown`. **Limits** cap concurrent runs and units per UTC day for a project.
- **Lease** is the short claim an executor holds on a running run, kept alive by heartbeat.

## Contract

- One route table declares every route with its method, path and required principal; the gateway and the client are both built from it.
- `PUT` on a run id is idempotent: the same id with the same normalized request returns the original run, and a different request is a conflict.
- A run's request, result and usage belong to its project; another project's key sees `not_found`.
- Management routes accept only the operator credential. Run routes accept only a project key. A revoked or unknown key is the same refusal.
- The provider credential never leaves the executor host. Callers supply text only.

## Invariants

- A run is executed at most once. A claim succeeds only on a queued run; an executor that stops heartbeating loses its lease and the run is settled as interrupted, never started again.
- Admission, claim, settlement and recovery each run in one storage transaction, so limits cannot be overrun by concurrent callers and usage is counted exactly once with the run's final state.
- Business rules exist once (domain and application). Storage adapters only persist and are tested by the same rule suite.
- Dependencies point down: hosts, adapters, application, domain, contracts and kernel. A test enforces it, and keeps the domain free of imports and the wire layers free of Node and provider code.
- Cancelling a running run takes effect at the next heartbeat and drops the result; usage already spent stays recorded.

## Non-goals

- No customer billing, payment or pricing: the platform meters units and enforces limits only.
- No caller-specific prompts, scoring or workflows; callers own those.
- No streaming of partial output; callers poll or long-poll a run.
- No automatic retry of a started run; retrying is a new run with a new id.
- No rate limiting of failed authentication in the app; the hosting layer fronts it.

## Design decisions

- **Domain rules once, storage dumb.** The first layout re-implemented admission and settlement in each store adapter, so every new adapter risked divergence. Rules now run over a small transactional record port, and a data host serves commands (the directory and ledger), not raw storage, so the rules always execute next to the data.
- **Executed at most once over at-least-once delivery.** Provider calls cost money and are not idempotent, so a lost executor is a failed run the caller can resubmit, not a silent second spend.
- **Heartbeat leases carry cancellation.** A cancel request is visible only on the run record, so the executor learns of it from the same heartbeat that keeps its lease, which also works across processes without a second channel.
- **Units, not tokens, are metered.** The capability decides what a unit is, so a second capability needs a schema and an executor, not a new accounting path.
- **Fetch-standard handlers.** The gateway, the data host and the executor endpoint take a `Request` and return a `Response`, so the same code runs behind a Node server and on an edge runtime; the Node bridge is one small adapter.
- **Provider availability is configuration at the gateway.** The gateway refuses to queue a run when its capability has no usable credential, instead of accepting work no executor can finish.
