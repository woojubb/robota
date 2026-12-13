---
'@robota-sdk/agent-provider': minor
---

OpenAI's and Gemini's model facts each come from one dated table. These providers answer limits and price per model, prices only on the vendor endpoint (and for OpenAI not when a non-default service tier is selected through the extra request body); `options.models` states facts for other models. OpenAI model snapshots answer with their model's row. A Gemini provider off its verified endpoint, or behind an executor, no longer applies its effort table to a direct call: effort resolves as not applied. Gemini 3.1 Pro Preview gains its list price with the long-prompt tier. Removed from `@robota-sdk/agent-provider/gemini`: the `GEMINI_MODEL_LAST_VERIFIED_AT` and `GEMINI_MODEL_SOURCE_URL` exports.
