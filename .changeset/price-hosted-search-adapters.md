---
'@robota-sdk/agent-provider': minor
---

The cost of a call that searched now includes the search fee where it can be known. Anthropic prices the web searches the call made (USD 0.01 each, every model), and OpenAI Responses prices its `web_search` calls on gpt-5.1, gpt-4.1 and gpt-4o (USD 0.01 each); before, those calls were costed as tokens only. A searched Responses call on gpt-4.1-mini or gpt-4o-mini, whose search content bills as input tokens the usage may not include, now has an unknown cost (`unit-unpriced`) instead of a low estimate. A searched Gemini call is also unknown, because the reply does not report the billed search count (uncited queries are billed too).
