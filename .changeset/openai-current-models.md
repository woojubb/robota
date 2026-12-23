---
'@robota-sdk/agent-provider': patch
---

The OpenAI provider knows the vendor's current text models, from `gpt-6.3-astra` to `gpt-5.2`, each with its context window, the most input it accepts, output limit, standard price with the rates for a long prompt, and reasoning effort values, as the vendor's pages state them. A conversation on one of them is now compacted automatically, its calls have an estimated cost, and an effort you choose is applied. Input tokens written to the prompt cache on the Responses API are counted as cache writes and priced at their own rate, while on Chat Completions they are still priced as input; a request that asks for a longer cache lifetime has no estimate.
