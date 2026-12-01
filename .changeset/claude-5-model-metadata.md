---
'@robota-sdk/agent-provider': patch
---

The Claude 5 family and Opus 4.7/4.8 now carry their context window, output limit and effort levels, and Sonnet 4.6's output limit is corrected.

Streamed usage now takes the final cumulative input and cache counts from the closing delta, so an endpoint that reports them only there no longer records zero input tokens.
