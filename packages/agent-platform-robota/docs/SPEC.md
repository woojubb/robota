# agent-platform-robota

## Purpose

Robota capabilities for `@robota-sdk/agent-platform`. It is the only hosting unit that depends on the Robota SDK, so the kit itself stays neutral and a deployment chooses which capabilities it offers.

## Contract

- `agent.run@1` hosts an agent: the model reasons, calls tools, reads their results and continues until it answers, and the run returns `{ output, modelCalls }`. It has two kinds of tools, offered to the model together:
  - **Function tools**, declared in the request with a JSON Schema for their arguments, run on the caller's side. When the agent calls them the run waits for the caller with `{ toolCalls }`, each with an id, a name and parsed arguments; the caller answers with one output per call.
  - **MCP tools** come from remote MCP servers (Streamable HTTP). A server is usually one of the project's `mcp` connections, named in `connections`, so its address, allowed tools, approval mode and credential are defined once in the project; a request may also give a server inline with its headers. The executor connects to each server for every segment, offers its tools as `<server>__<tool>`, and calls them itself; every request it sends names the run and its project in `robota-run-id` and `robota-project-id`, which no stored or inline header can set, so a server that keeps a record of the runs it started can tell on whose behalf it is called. Which calls wait for approval is decided per tool: the server's approval mode reads what the server declares about each tool's effect (a tool that declares nothing counts as one that may destroy, as MCP defines it), and the project's own lists of tools that always or never wait win over both. A call that waits is put to the caller in the same `{ toolCalls }`, marked with its server, and the caller answers with a decision; an approved call is made, a declined one is reported to the model as declined, with the caller's reason when it gives one.
- Calls to tools the run does not offer, and arguments that are not a JSON object, are answered by the loop itself as tool errors the model can read, so they never reach the caller or a server.
- While it works, an agent run reports each model message, tool call and tool result as a step.
- An agent run saves its conversation, so a later run that names it as `previousRunId` continues the same conversation; each run has its own bound on model calls, and its last allowed call is made without tools so the agent answers with what it has.
- The `mcp` connection kind takes an https address, how it authenticates, an optional list of allowed tools, an approval mode and the tools that always or never wait. With headers, its secrets are the request headers sent only to that server; with OAuth, a person signs it in through the server's authorization server as the MCP authorization spec describes (discovered from the server's challenge or its well-known metadata, the platform known by a client id the service issued, its client metadata document or a registration, PKCE and the resource indicator), and its secrets are the tokens. A client id issued with a secret keeps that secret as the connection's one stored secret: the gateway never reads it, so a sign-in's return keeps the code for `mcp.sign-in@1`, whose run presents the secret the way the authorization server takes it, exchanges the code and stores the tokens, or drops the code and notes why. One run at a time renews them before connecting, and tokens are never sent to an address other than the one they were issued for; a renewal the service refuses fails the run by the connection's name and asks for a new sign-in. When a server refuses a request for want of scope, the connection is noted as asking for more consent, with the scopes granted and the ones asked, and the next sign-in requests them all; a refused connect fails the run by name and a refused tool call tells the agent nothing was done. `mcp.tools@1` connects to one such connection and lists the tools an agent would be offered, so a connection can be tested before a run depends on it.
- `agent.turn@1` runs one model turn over text with no tools, and returns `{ output }`.
- A request names its input, optional instructions, an optional model and optional bounds. The model must be one the operator offers; without one the operator's default is used, and the normalized request always carries the model, so the run's digest and its execution agree.
- One unit is one token, summed over every model call of a run. Usage is `reported` when the provider gave token counts and `unknown` otherwise; tokens already spent when a run is cancelled or fails are reported with that run.
- The provider credential belongs to the executor's configuration and never appears in a request, a result, a step or an error. A connection's headers stay in the project and are read by the executor for each segment, so a run's request names the server and never carries them; inline headers are stored with the run's request. Either way they are sent only to that server, and a connection deleted while a run uses it fails the run by name; a server that cannot be reached, or whose address the platform may not reach, fails the run by its name, never by its URL, its address or its headers.

## Invariants

- Each capability description includes a valid example request, so a generic console can offer it.
- The fixture executors answer deterministically without a provider, for tests and trials only.

## Non-goals

- The platform never calls the caller's own server: function tools come back to the caller as an action. The only outbound calls are to the MCP servers a request names, through an egress that refuses loopback, private and link-local destinations.
- No stdio MCP servers, MCP prompts or resources, files or code execution inside a hosted run.

## Design decisions

- **Approval follows the tool, and the owner has the last word.** A server knows which of its tools only read and which destroy, so its declarations set a sensible default without listing every tool; they are claims about the server's own tools, so the project can still require or skip approval for any tool by name, and the default asks for anything that does not say it is harmless.
- **Two ways to give an agent a tool.** A function tool keeps data and side effects where they live, at the cost of a round trip through the caller; an MCP tool runs without one, for tools the caller is willing to expose at an endpoint. Approval on an MCP server turns the second into the first only for the decision, not for the data.
- **Servers by reference.** Repeating a server's address and credential in every request spreads the credential into every caller and every stored run; naming a project connection keeps it in one write-only place, lets an owner rotate it or narrow its tools without touching callers, and is checked at submission.
- **The loop keeps its own transcript.** The conversation is saved as plain JSON messages rather than as a live session, so a run can stop for its caller's tool results, hold no executor while it waits, and resume on any executor, and a later run can continue it.
