---
'@robota-sdk/agent-platform': patch
'@robota-sdk/agent-platform-robota': minor
---

A hosted run's usage records what its model provider stated it charged, in `detail.chargeMicroUsd`, and how many calls that sum leaves out, in `detail.unstatedCharges`. The host builds the provider: `createProvider` replaces `apiKey`, `baseURL` and `timeoutMs`, and without it the model capabilities are unavailable. `agent.turn@1` fails with `agent.turn/input-too-long` when the model's stated window cannot hold the input, instead of returning the notice as the answer. `@robota-sdk/agent-platform` exports `addUsage`.
