---
'@robota-sdk/agent-platform': minor
---

`@robota-sdk/agent-platform/caller` carries a host's persisted run request through submission, observation, action answers, and bounded retries. Its leftover worker stops, settles, and deletes runs after a call ends. The host supplies synchronous transaction and row adapters so action effects and their answers are kept together and can be recovered after a restart.
