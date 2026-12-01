---
'@robota-sdk/agent-core': patch
'@robota-sdk/agent-provider': patch
'@robota-sdk/agent-framework': patch
'@robota-sdk/agent-product': patch
'@robota-sdk/agent-session-analytics': patch
---

Model prices now come from a registry that each provider fills for its own models: agent-core holds none and `MODEL_PRICES` is gone, and provider catalog entries no longer carry per-token cost. Claude, OpenAI and Gemini register their current list prices when a provider or definition is created, and a model nobody registered has no cost instead of a guessed family price. A model priced by prompt length (Haiku 5.5) is priced per request, so a turn split across models prices each call on its own and `/cost` leaves such a model's turn unpriced when it has only the turn's totals.
