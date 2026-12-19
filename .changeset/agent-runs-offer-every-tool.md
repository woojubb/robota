---
'@robota-sdk/agent-platform': minor
'@robota-sdk/agent-platform-robota': minor
---

A function tool given to `agent.run@1` is always offered to the model. A part of its schema without a single type made the provider leave the whole tool out, and nobody was told. An `enum` or `const` without a `type` now gets the type of its values, a list of types becomes `anyOf`, and an empty schema means any value. A schema that cannot be offered, such as `properties` without a `type` or a `type` beside `anyOf`, is refused with `invalid_request`, which names the tool, the place and what to write instead. The stored request stays as it was sent. A tool of an MCP server is offered too: only what is at fault is left out of its arguments, and its description says what that is.

A capability may have a `check`, which refuses a complete request. It judges new runs only, so repeating the submission of an existing run still answers with that run.

`web.withhold` takes up to 600 words instead of 100.
