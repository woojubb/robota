---
'@robota-sdk/agent-provider': minor
---

Anthropic's model facts come from one dated table. An Anthropic provider answers limits and price per model, and prices only on the vendor endpoint; `options.models` states facts for other models. An unlisted model with no `maxTokens` is refused before any request instead of sending a fixed default. An environment-redirected base URL, an executor or an injected client with no readable base URL counts as a non-vendor endpoint: no cache breakpoints and non-vendor structured-output provenance. Removed from `@robota-sdk/agent-provider/anthropic`: the `ANTHROPIC_MODEL_LAST_VERIFIED_AT` and `ANTHROPIC_MODEL_SOURCE_URL` exports.
