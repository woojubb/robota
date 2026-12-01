---
'@robota-sdk/agent-core': patch
'@robota-sdk/agent-provider': patch
'@robota-sdk/agent-framework': patch
'@robota-sdk/agent-product': patch
'@robota-sdk/agent-session-analytics': patch
---

Model prices now come from a registry that each provider fills for its own models. `MODEL_PRICES` remains a deprecated view of the registry for existing SDK consumers. Claude, OpenAI and Gemini register their list prices when a provider or definition is created. Models without a registered price have no estimated cost. A model with prompt-length pricing (Haiku 5.5) is priced per request. `/cost` leaves its turn unpriced when only turn totals are available.
