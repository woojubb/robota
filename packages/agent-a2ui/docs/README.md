# @robota-sdk/agent-a2ui

Render an agent's declarative A2UI 1.0 messages, update a surface as components arrive and send a user's choice back as structured data. Use the message helpers alone or add a React renderer to a browser host.

The renderer keeps a local catalog and passes approved event names to the host. The host validates the payload and decides whether to send it. No transport or running Robota session is required.

See the [package guide](../README.md) for the supported components and A2A data parts. Try the [meeting time example](../examples/choice.tsx) without a provider or an account.
