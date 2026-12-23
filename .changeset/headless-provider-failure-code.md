---
'@robota-sdk/agent-framework': patch
---

The `error_code` of a failed headless JSON result says what failed instead of what words the message holds. A provider call that failed is `api_error`: refused, overloaded, rate limited, failed on the server, dropped or ended by the idle timeout. A setup no call can be made with, whatever keeps the session from starting, is `config_error`, and a failed tool or execution stays `tool_error`.
