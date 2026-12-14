---
'@robota-sdk/agent-platform-robota': patch
---

An agent run's model calls go through the SDK's one call path, and its units are counted from attested usage only. A reply whose token counts no adapter attested reports unknown units instead of reported ones.
