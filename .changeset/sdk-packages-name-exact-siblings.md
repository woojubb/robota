---
'@robota-sdk/agent-executor': patch
'@robota-sdk/agent-framework': patch
'@robota-sdk/agent-interface': minor
'@robota-sdk/agent-mcp': minor
'@robota-sdk/agent-plugin': patch
'@robota-sdk/agent-product': patch
'@robota-sdk/agent-provider': patch
'@robota-sdk/agent-roundtable-acp': patch
'@robota-sdk/agent-roundtable-robota': minor
'@robota-sdk/agent-session': patch
'@robota-sdk/agent-session-analytics': patch
'@robota-sdk/agent-subagent-runner': patch
'@robota-sdk/agent-telemetry-otel': patch
'@robota-sdk/agent-tools': minor
'@robota-sdk/agent-transport': minor
'@robota-sdk/agent-ui-terminal': patch
'@robota-sdk/agent-ui-web': patch
---

An SDK package installs the other `@robota-sdk` packages it needs at exactly the versions it was built and tested with. Before, it accepted later ones, and a later minor could have removed something it uses.

None of them is left to install as a peer: `agent-interface`, `agent-mcp` and `agent-tools` bring `agent-core`, `agent-roundtable-robota` brings `agent-core` and `agent-session`, and `agent-transport` brings `agent-keyring` and `agent-remote-pairing`.

An application that names several SDK packages itself takes versions that agree on every SDK package they share, as the latest versions of all of them do, and saves them exactly. When the versions are mixed, a second copy of a package is installed, which `npm ls` shows.
