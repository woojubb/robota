---
'@robota-sdk/agent-provider': minor
---

DeepSeek and Qwen model facts come from one dated table each, and their providers answer limits per model; `options.models` states facts for other models. DeepSeek's default model becomes `deepseek-flash` (the vendor retired `deepseek-v4-flash`, which it still serves with `deepseek-flash`), and the discontinued `deepseek-chat` and `deepseek-reasoner` are no longer offered. Qwen offers context windows for its three models. The local (gemma) definition offers no model catalog and answers only the limits and prices its options state. Removed from `@robota-sdk/agent-provider/deepseek`: the `DEEPSEEK_DEPRECATED_ALIAS_RETIREMENT_DATE`, `DEEPSEEK_MODEL_CATALOG_SOURCE_URL`, `DEEPSEEK_MODEL_LAST_VERIFIED_AT` and `DEEPSEEK_MODEL_LIST_SOURCE_URL` exports. Removed from `@robota-sdk/agent-provider/qwen`: the `QWEN_MODEL_SOURCE_URL` and `QWEN_MODEL_LAST_VERIFIED_AT` exports.
