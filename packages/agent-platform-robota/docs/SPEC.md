# agent-platform-robota

## Purpose

Robota capabilities for `@robota-sdk/agent-platform`. It is the only hosting unit that depends on the Robota SDK, so the kit itself stays neutral and a deployment chooses which capabilities it offers.

## Contract

- `agent.turn@1` runs one agent turn over text on a Robota session with no local tools, and returns `{ output }`.
- A request names its input, optional instructions, an optional model and an optional output cap. The model must be one the operator offers; without one the operator's default is used, and the normalized request always carries the model, so the run's digest and its execution agree.
- One unit is one token. Usage is `reported` when the provider gave token counts and `unknown` otherwise; tokens already spent when a run is cancelled or fails are reported with that run.
- The provider credential belongs to the executor's configuration and never appears in a request, a result or an error.

## Invariants

- The capability description includes a valid example request, so a generic console can offer it.
- The fixture executor answers deterministically without a provider, for tests and trials only.

## Non-goals

- No tools, files or connectors inside a hosted turn; a capability that needs them is a new capability with its own id.
- No conversation state across runs; a caller sends the context it wants in the request.
