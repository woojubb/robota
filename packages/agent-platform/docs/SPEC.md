# agent-platform

## Purpose

The kit for running capabilities as a multi-tenant hosted service. A project holds keys, limits and usage; an authenticated caller submits a run of a capability and observes it through a versioned HTTP contract. Robota's own server is one composition of this kit; any other deployment composes the same parts with its own capabilities, storage, sign-in, admission rules and hosting instead of forking it.

## Concepts

- **Account** is a person who signs in with an email and password and owns projects; an admin account holds the operator's powers. **Project** is the unit of ownership and limits. **Principal** is who acts: an operator, an account, or a project through one of its keys. An **authenticator** turns credentials into a principal; an **authorizer** decides what that principal may call.
- **Capability** is a named, versioned kind of work. It validates its own request and names its unit of usage. The kit admits, meters and recovers runs of any capability without knowing what they do. A **binding** pairs a capability with the executor that runs it; an **offer** is what a gateway that does not hold the executor knows: the capability and whether it can run now.
- **Run** is an admitted, idempotent, durable instance of a capability: `queued`, `running`, then `succeeded`, `failed` or `cancelled`. A run may also stop as `requires_action` to ask its caller something (an agent asks for the results of the caller's own tools) and continue once answered; each pass through `running` is a **segment**. While it works, a run appends public **steps**; between segments it keeps a private **state** that only its executor reads. Every transition is appended to the **run event log**.
- **Connection** is a named, reusable definition a project keeps for its runs, such as a remote MCP server with its address and credentials. A **connection kind** decides what a valid connection of its kind is; a run's request names connections, never repeats their secrets.
- **Usage** is the units a run consumed, `reported` or `unknown`. **Limits** cap a project's concurrent runs and its units per capability per UTC day; an **admission policy** applies them and can be replaced.
- **Lease** is the short claim an executor holds on a running run, kept by heartbeat.
- **Directory** owns projects and keys; **Ledger** owns runs, usage and events; **RunService** is the one place a run is submitted, observed and cancelled from any entry point.
- **Hosts** are the deployment shapes: one standalone process, or a split of a data host, stateless gateways and executors, linked by a versioned command protocol.

## Contract

- One route table declares every public route with its method, path and required principal, grouped as system, management and run routes; gateways and clients are built from it. A run is submitted as a capability id and that capability's request.
- Submitting a run id is idempotent: the same id with the same normalized request returns the original run, a different request is a conflict.
- A waiting run shows its caller an action with an id and a deadline. The caller answers that action; the run's capability validates the answer, and the run is queued for its next segment. An answer to any other action, a second answer, or one after the deadline is refused; an action left unanswered past its deadline fails the run as expired.
- A run may name a succeeded run of the same capability in the same project as `previousRunId`; it starts from the state that run saved, so a conversation continues across runs.
- Reading a run with a wait returns as soon as the run changes (a step, a wait for its caller, its end), and at once when it is finished or waiting for its caller.
- A run's request, result and usage belong to its project; another project's key is refused. An operator may submit and observe a run on behalf of a project, under that project's limits and metering.
- An account signs up (where the deployment allows it) and signs in with an email and password into a browser session carried in a cookie that scripts cannot read; it expires, a password change ends every other session of the account, and a state change made with it must come from the gateway's own origin. A gateway assembled for machines offers no sign-in and ignores session cookies.
- A member account sees and manages only the projects it owns, which get the deployment's member limits and count against a per-account cap; limits, suspension, the event log and the account list are operating powers of operators and admin accounts. Another account's project is answered as not found.
- The event log carries each run's admission, each segment's start, each wait and answer, and its finish once, in order, with the whole run's usage on its finish; it is the export point for billing and analytics.
- A project may keep a **webhook**: its run events of the types it chose (by default a wait for the caller and a finish) are posted to an https address, signed with a secret the project sees only when it is issued, at least once and in log order, from where the receiver last acknowledged. A failing receiver is retried with growing pauses without losing its place; a new webhook reports what happens after it exists.
- Capability credentials stay with the executor that holds them; callers and gateways never see them. A connection's secrets are write-only: views name them, a replacement that omits them keeps them while the kind is unchanged, and only the executor holding a running run of the project reads them. They are stored only sealed with the data host's keyring and bound to their connection, so a copy of the storage, or a sealed value moved onto another record, reveals no secret value; a deployment without a keyring stores connections without secrets. A run naming a connection its project lacks is refused at submission.
- Every dependency on the deployment around the kit is a port, so a deployment replaces any of them without changing the kit.

## Invariants

- Each segment is executed at most once. Only a queued run can be claimed; an executor that stops heartbeating loses its lease and the run is settled as interrupted, never started again.
- A run's state and its caller's answer reach only the executor holding the run; views never carry them. What an executor may store (steps, action, state, result) is bounded next to the data.
- Admission, claim, progress, settlement, answers and recovery each run in one serializable storage transaction, with their event. The concurrency limit is exact and counts queued and running runs; a run waiting for its caller holds no executor and no slot. The daily unit limit is a soft cap over settled usage: segments in flight when it is crossed may finish past it, bounded by the concurrency limit times what one segment can spend, and an answer is admitted under the same limits as a new run. Each segment's usage is added once, in the transaction that ends the segment; the run is counted once, when it finishes.
- Usage already spent stays metered when a run is cancelled or fails and its executor can say how much; a failure that cannot say counts as zero, marked `unknown`.
- Business rules exist once, in the domain and application layers. Storage adapters only persist and pass the same rule suite.
- The main entry and the client are platform-neutral: web-standard globals only. Node built-ins appear only behind `./node`; `./cloudflare` is typed against the shape of the runtime's objects and imports none of its libraries. Dependencies point down through hosts, adapters, application, domain, contracts and kernel; a test enforces both.
- The data host grants each command face separately: a gateway's token opens the directory, intake, recovery, events and webhooks; an executor's token opens only execution. It refuses a command whose arguments have the wrong types, or whose body is too large, before any rule runs; values, ranges and sizes are left to the rules, so a split deployment answers a bad argument exactly as a single process does. The data host and the executor's dispatch endpoint must not be reachable from outside the deployment. Every token option takes several values, so tokens rotate without downtime.
- A store refuses data written by a newer record schema.
- An executor can only report on and finish a run it holds: progress or a settlement from another owner is ignored, one that reports negative or fractional usage is refused and recorded as a failure with unknown usage, and one that fails to arrive is retried, so no outcome is lost as an interruption. A cancel requested during a segment ends the run cancelled however the segment ended.
- The kit never writes to a console; failures hidden from callers go to the composition's reporter.

## Non-goals

- No customer billing, payment or pricing: the kit meters units, enforces limits and exports events.
- No caller-specific prompts, scoring or workflows; callers and capabilities own those.
- No streaming of partial results; callers long-poll a run, which wakes on each step.
- The kit never calls a caller's systems: a capability that needs the caller's tools or data asks for them as an action, and the caller's own server answers.
- No automatic retry of a started run; retrying is a new run with a new id.
- No rate limiting of failed authentication; the hosting layer in front provides it.

## Design decisions

- **Rules once, storage dumb.** Admission and settlement written inside each storage adapter would diverge as adapters multiply. Rules run over small transactional record ports, and a data host serves commands, not raw storage, so the rules always execute next to the data.
- **Asynchronous, serializable transactions.** A synchronous port would exclude every networked database. An asynchronous transaction admits them all, and an embedded store meets the same contract by running one transaction at a time.
- **Use cases outside the transport.** Submitting a run (capability check, normalization, the idempotency digest, admission, dispatch) lives in RunService, so a queue consumer or scheduler shares the HTTP gateway's rules instead of copying them.
- **Authentication and authorization apart.** Sign-in varies by deployment (keys, sessions, signed requests); access rules vary by business (several operators, read-only support). Separate ports let each change alone.
- **At most once over at-least-once delivery.** Capability calls can cost money and are not idempotent, so a lost executor yields a failed run the caller resubmits, not a silent second spend. Dispatch resolves on acceptance, so a short-lived gateway does not have to outlive the run.
- **Least privilege between hosts.** The executor runs third-party output and is the most exposed host, so its token can claim and settle runs but cannot read projects or mint keys. The command protocol is versioned, so hosts deployed at different times refuse what they do not speak instead of misreading it.
- **Waiting happens next to the data.** A caller waiting for a run makes one command, held by the ledger until the settlement it commits wakes it, instead of polling: where every data-host command is a billed request, a wait costs one, not dozens. This leans on the data host being the only writer of its records; a deployment with another writer still gets a correct answer, only at the end of the wait.
- **Waiting for the caller holds nothing.** A run that needs its caller's answer ends its segment with an action and a private state instead of keeping an executor busy, so a slow or absent caller costs no compute and no concurrency, the caller's tools stay on the caller's side, and a resumed segment is claimed, leased and recovered exactly like a first one.
- **Heartbeat carries cancellation.** A cancel request lives on the run record, so the executor learns it from the heartbeat that keeps its lease, across processes and without a second channel.
- **Connections belong to the project, kinds to the deployment.** A tool server defined once in the project, with its credential stored apart from every request, is reused by name across runs and keys, and rotating it changes no caller. The kit stores connections of any kind; a deployment registers the kinds its capabilities understand, so a new kind needs no change to the kit or the console.
- **Units per capability.** The capability defines the unit, and daily usage is counted per capability, because units of different capabilities are not comparable.
- **Webhooks are signed and sent next to the data.** The signing secret is opened only where it is sealed, so no gateway or executor holds it; a delivery starts when a transaction logs events and again on every sweep, which needs no queue of its own and lets the event log stay the single record of what to send.
- **Stateless browser sessions.** A session names its account, the account's session version and an expiry, signed with the deployment's secret, so a gateway needs no session store; raising the version ends every session of the account, rotating the secret ends all of them, and signing out clears the cookie but cannot recall a copy, which the expiry bounds.
- **Passwords stay next to the data.** Hashing uses PBKDF2 on web-standard crypto, so no identity service is required, and the hash never leaves the data host: the gateway asks it to verify a password and receives the account without it. A deployment with its own identity provider replaces the authenticator instead.
- **A console that knows no capability.** The console is a small site (a landing page, the API guide, sign-in, projects with their playground, keys and quick start, account settings and admin pages) whose forms and examples come from what each capability describes, so a deployment's own capabilities appear in it without changing the console; the deployment gives only its title and where machines call the API.
- **Fetch-standard handlers and an embedded console.** Gateway, data host and executor endpoint take a `Request` and return a `Response`, and the console ships as embedded files, so the same kit runs behind a Node server or on an edge runtime with no file system.
