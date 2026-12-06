# agent-platform-robota

## Purpose

Robota capabilities for `@robota-sdk/agent-platform`. It is the only hosting unit that depends on the Robota SDK, so the kit itself stays neutral and a deployment chooses which capabilities it offers.

## Contract

- `agent.run@1` hosts an agent: the model reasons, calls tools, reads their results and continues until it answers, and the run returns `{ output, modelCalls }`. The tools are the caller's, declared in the request with a JSON Schema for their arguments. When the agent calls them the run waits for the caller with `{ toolCalls }`, each with an id, a name and parsed arguments; the caller answers with one result per call, and the agent goes on from there. Calls to tools the request did not declare, and arguments that are not a JSON object, are answered by the loop itself as tool errors the model can read, so they never reach the caller.
- While it works, an agent run reports each model message, tool call and tool result as a step.
- An agent run saves its conversation, so a later run that names it as `previousRunId` continues the same conversation; each run has its own bound on model calls, and its last allowed call is made without tools so the agent answers with what it has.
- `agent.turn@1` runs one model turn over text with no tools, and returns `{ output }`.
- A request names its input, optional instructions, an optional model and optional bounds. The model must be one the operator offers; without one the operator's default is used, and the normalized request always carries the model, so the run's digest and its execution agree.
- One unit is one token, summed over every model call of a run. Usage is `reported` when the provider gave token counts and `unknown` otherwise; tokens already spent when a run is cancelled or fails are reported with that run.
- The provider credential belongs to the executor's configuration and never appears in a request, a result, a step or an error.

## Invariants

- Each capability description includes a valid example request, so a generic console can offer it.
- The fixture executors answer deterministically without a provider, for tests and trials only.

## Non-goals

- No tools run on the platform: an agent's tools run on the caller's side, and the platform never calls out to the caller.
- No files, connectors or code execution inside a hosted run.

## Design decisions

- **The loop keeps its own transcript.** The conversation is saved as plain JSON messages rather than as a live session, so a run can stop for its caller's tool results, hold no executor while it waits, and resume on any executor, and a later run can continue it.
