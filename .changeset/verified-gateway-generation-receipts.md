---
'@robota-sdk/agent-provider': patch
---

`./vercel-ai-gateway` charges a call from the matched Vercel AI Gateway generation receipt. The receipt is requested only for a call the gateway's own endpoint answered, whose response or stream carried one consistent generation ID and token counts for the requested model. Receipt size and lookup time are bounded independently of generation idleness. Billing stays unknown when the gateway cannot confirm the charge, the receipt belongs to another generation or model, or the generation uses bring-your-own-key billing.
