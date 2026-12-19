---
'@robota-sdk/agent-platform-robota': minor
---

`agent.run@1` takes `history`: what the person and the agent said before `input`, as messages with a role, at most 100 of them and 32,768 characters together. The agent may have begun the conversation, and a run that also names `previousRunId` reads the history after that run's conversation.
