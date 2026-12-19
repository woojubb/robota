---
'@robota-sdk/agent-platform-robota': minor
---

`agent.run@1` checks what a model sends to a function tool against the tool's schema before the run waits for its caller. A call that does not fit is answered inside the run with the field, what is wanted and the choices, so the agent can put it right without a round trip. The caller gets the arguments without fields that are `null` though not required and not nullable, and with undeclared fields kept when allowed, refused by `additionalProperties: false`, or validated by a schema-valued `additionalProperties`. A part that cannot be judged, such as `$ref`, `oneOf`, `allOf` or `pattern`, never refuses a call; calls too large to judge also reach the project. A refusal counts as a model call even though the project does no work. The stand-in agent calls the first function tool with arguments its schema takes.
