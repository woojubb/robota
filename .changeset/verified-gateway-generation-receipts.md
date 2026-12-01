---
'@robota-sdk/agent-provider': patch
'@robota-sdk/agent-core': patch
---

Use a matched Vercel AI Gateway generation receipt for Chat Completions charges. Bound receipt size and lookup time independently from generation idleness. Leave billing unknown when the gateway cannot confirm the charge or the generation uses bring-your-own-key billing.
