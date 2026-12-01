# Reconcile billing for the capped source CLI smoke

The smoke sends one text prompt through the source CLI and runs `/cost` in the same session.
The relay pins the OpenRouter Chat Completions model `meta-llama/llama-3.3-70b-instruct`
to `deepinfra/turbo`, disables fallback, and applies the published prompt and completion
price ceilings. Its $0.01835008 ceiling reserves the full published 131,072-token context and
16,384-token completion envelope. The smoke requests at most 64 output tokens and reserves the
whole input allowance. [Exact endpoint catalog](https://openrouter.ai/api/v1/models/meta-llama/llama-3.3-70b-instruct/endpoints) · [Routing and price filters](https://openrouter.ai/docs/guides/routing/provider-selection)

Before enabling an upstream run, the owner reviews a dedicated workspace and API key with a spend
limit. Verify that this workspace has no eligible BYOK key, private endpoint, or preset that can
change the route or pricing. Confirm that the published maximum rates cover all enabled charges
and that the route enforces the token limits. The contract records that review and has an expiry.
[BYOK routing](https://openrouter.ai/docs/guides/overview/auth/byok)

Store the reviewed JSON in `ROBOTA_LIVE_CHAT_CONTRACT`. The example expiry is a placeholder for
the deadline of the operator's review. Supply the dedicated key securely through
`ROBOTA_LIVE_CHAT_API_KEY`.

```json
{
  "endpoint": "https://openrouter.ai/api/v1/chat/completions",
  "provider": "deepinfra/turbo",
  "model": "meta-llama/llama-3.3-70b-instruct",
  "sharedCapacityOnly": true,
  "validUntil": "REPLACE_WITH_REVIEW_EXPIRY_ISO_TIMESTAMP",
  "evidence": {
    "limits": "https://openrouter.ai/api/v1/models/meta-llama/llama-3.3-70b-instruct/endpoints",
    "pricing": "https://openrouter.ai/api/v1/models/meta-llama/llama-3.3-70b-instruct/endpoints",
    "routing": "https://openrouter.ai/docs/guides/routing/provider-selection#disabling-fallbacks"
  }
}
```

After the owner approves the controlled run, invoke it once with the reviewed configuration.

```sh
node scripts/harness/cli-replay-smoke.mjs --live
```

The dedicated key stays with the relay. The source CLI receives a disposable loopback credential
and uses disposable HOME and product state. The smoke checks the stream charge against the
non-BYOK generation receipt and verifies the CLI token counts. The report records the matched
charge in integer nano-USD and the reservation. A displayed CLI estimate, when available, is a
separate field. [Usage accounting](https://openrouter.ai/docs/cookbook/administration/usage-accounting) · [Generation lookup](https://openrouter.ai/docs/api/api-reference/generations/get-generation)

Run the loopback proof with the source CLI prerequisites installed. It uses synthetic credentials
and originates no paid calls.

```sh
ROBOTA_CAPPED_SOURCE_PROOF=1 pnpm exec vitest run scripts/__tests__/cli-replay-live.test.mjs scripts/__tests__/cli-replay-smoke.test.mjs scripts/__tests__/cli-replay-spend.test.mjs
```

Keep the recurring workflow disabled through the controlled run. After the receipt passes and the
owner approves recurrence, set `ROBOTA_LIVE_CHAT_ENABLED` to `true`. The same workflow runs weekly
and on eligible release builds, checking the tagged source on `main`.
