# @robota-sdk/agent-roundtable-acp

## 0.2.0
### Minor Changes

- d2e4ed4: Shared turns now include the optional context summary before new messages. Summary and message lines remain quoted, and the purpose appears only on the first turn.

### Patch Changes

- 46dace1: `@robota-sdk/agent-roundtable-acp` installs the other `@robota-sdk` packages it needs, `agent-os` and `agent-roundtable`, at exactly the versions it was built and tested with. Before, it accepted later ones, and a later minor could have removed something it uses.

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
