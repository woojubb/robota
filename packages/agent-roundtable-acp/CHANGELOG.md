# @robota-sdk/agent-roundtable-acp

## 0.1.1
### Patch Changes

- 496b355: An SDK package installs the other `@robota-sdk` packages it needs at exactly the versions it was built and tested with. Before, it accepted later ones, and a later minor could have removed something it uses.
  
  None of them is left to install as a peer: `agent-interface`, `agent-mcp` and `agent-tools` bring `agent-core`, `agent-roundtable-robota` brings `agent-core` and `agent-session`, and `agent-transport` brings `agent-keyring` and `agent-remote-pairing`.
  
  An application that names several SDK packages itself takes versions that agree on every SDK package they share, as the latest versions of all of them do, and saves them exactly. When the versions are mixed, a second copy of a package is installed, which `npm ls` shows.
- Updated dependencies [713468b]
- Updated dependencies [450a64f]
  - @robota-sdk/agent-os@3.5.0

## 0.1.0
### Minor Changes

- 4959ef0: `@robota-sdk/agent-roundtable-acp` is published for the first time. It seats an Agent Client Protocol agent as an `agent-roundtable` participant: the agent receives only the new public messages of each turn, and the text it says in reply becomes the turn's message. `spawnAcpAgent` launches the agent as a child process with exactly the environment it is given and ends its process group when the session closes.

### Patch Changes

- Updated dependencies [7e88f38]
- Updated dependencies [b00bd8f]
- Updated dependencies [4c10293]
- Updated dependencies [e221ebc]
- Updated dependencies [1b2c8b6]
- Updated dependencies [0252ad0]
- Updated dependencies [8aa2e4b]
- Updated dependencies [5aa99c6]
- Updated dependencies [6dd87cb]
- Updated dependencies [f57874b]
  - @robota-sdk/agent-os@3.3.3
  - @robota-sdk/agent-roundtable@3.3.0
