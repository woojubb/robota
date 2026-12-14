---
'@robota-sdk/agent-cli': patch
---

An entry adds providers to the product's own set through `providerAdditions`, which every provider-listing site, the subagent worker and the child and restart environments share, and which leaves the set the product's own so child-process subagents still rebuild it. The native runtime is offered by the published entry only where its install root is configured, and the root now reaches daemon children, subagent workers and directory-change restarts. The restart storage of a managed run is decided once beside the execution journal's store.
