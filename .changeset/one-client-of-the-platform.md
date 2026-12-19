---
'@robota-sdk/agent-platform': minor
'@robota-sdk/agent-platform-robota': minor
---

`PlatformClient` bounds the time of every call and makes one that got no answer once more when that is safe: reads, and what names its run (submitting, answering, cancelling, deleting). `pause` in its options passes the time before that second try. An answer that was taken although its receipt was lost, or that another sender was faster with, gives the run back as it is now instead of `run_conflict`. `runToCompletion`, `waitForRun` and `runInProject` take `answer`, which answers what the run asks, and fail with the code `timeout`, no longer `network`, when their own time is over. `deleteEndUserRuns` goes on until there are no more runs to find. A reply that is not JSON, or a deletion that does not say what it deleted, is an error. `isUnanswered` and `MAX_BODY_BYTES` are exported.

`@robota-sdk/agent-platform-robota/contract` is `agent.run@1` for its callers, without the SDK: its types and limits, `isOver`, `stepsOf`, `askedOf`, `sourcesOf`, `useOf`, `answerWith`, `estimateTokens` and `startAgentRun`, which moved there and takes its options as one object. `@robota-sdk/agent-platform-robota/testing` is a stand-in platform for the tests of a service.
