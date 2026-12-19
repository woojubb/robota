---
'@robota-sdk/agent-platform': minor
'@robota-sdk/agent-platform-robota': minor
---

`agent.run@1` takes `history`: what the person and the agent said before `input`, as messages with a role, at most 100 of them and 32,768 characters together. The agent may have begun the conversation, and a run that also names `previousRunId` reads the history after that run's conversation.

With `web`, a run may look things up: the agent gets `web_search` and `read_page`, at most 8 and 5 times in a run (3 and 2 where the request names no number), each result names its `sources` on its step, and the usage counts `webSearches` and `webPages`. What a search states it was charged adds to the run's `chargeMicroUsd`, and to no units. `read_page` opens only an address that a search of the run returned or that the person wrote. A search that holds one of the words in `web.withhold`, an email address or a phone number is not sent. A deployment offers it to the projects an operator made with `web: 'operator-projects'` on the capability, and gives its executor the search and the page reader as `IWebAccess`; without one such a run fails with `agent.run/web-unsupported`. The stand-in agent has a web of its own, which an input with `[fixture:search]` uses.

A capability learns which account owns the project that asks, as `ownerId` in `ICapabilityContext`; a project an operator made has none.
