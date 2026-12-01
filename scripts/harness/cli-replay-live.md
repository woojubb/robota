# Run a capped Messages transport

The development transport listens only on loopback and forwards supported Messages calls to one
explicit HTTPS route. Start it only after verifying an upstream contract for that route and exact
model. A contract file expresses the operator's verification. The file does not establish the
provider's limits by itself.

Verify the following for the route:

- The endpoint serves the exact model, without automatic fallback, routing, or retries.
- The prompt bound includes every billed input token, including provider-added context and cache reads
  and writes. A token-count estimate cannot establish this bound.
- The endpoint enforces the requested output limit across all billed output. Confirm the model's
  maximum output limit separately.
- The input and output rates cover the highest applicable charge across allowed tiers and token
  types, including cache writes. The route has no additional charge outside these rates.
- The upstream uses the configured API version and reports cumulative usage in its Messages event
  stream. Verify the exact response model ID.

Supply these fields in a local JSON contract:

- `surface` is `messages-sse-text-and-client-tools`.
- `endpoint` is the exact canonical HTTPS URL ending in `/v1/messages`.
- `model` is the exact upstream model ID.
- `apiVersion` is the provider API date in `YYYY-MM-DD` format.
- `validUntil` is an ISO timestamp in the future. Revalidate the contract before renewing it.
- `evidence` contains HTTPS references named `limits`, `pricing`, and `routing`.
- `maxPromptTokens` and `maxOutputTokens` are the verified positive integer limits.
- `maxPromptNanoUsdPerToken` and `maxOutputNanoUsdPerToken` are the maximum token prices,
  rounded up to positive integer nano-USD. Multiply a USD-per-million-token price by 1,000
  to express it in nano-USD per token.

Run the transport with a positive integer per-run ceiling in nano-USD.

```sh
node scripts/harness/cli-replay-live.mjs --live \
  --endpoint "$REVIEWED_ENDPOINT" --model "$REVIEWED_MODEL" \
  --contract "$REVIEWED_CONTRACT" --ceiling-nano-usd "$RUN_CEILING_NANO_USD"
```

Use the printed `baseUrl` as `ANTHROPIC_BASE_URL` for a disposable source CLI run. Configure one
Messages provider with the exact model and no provider `baseURL`, fallback credential, or
alternative route. Set `options.nativeWebTools.webSearch` to `false` on the provider profile.
Keep `HOME` and `PRODUCT_USER_STATE_DIR` disposable, disable telemetry, and start the CLI with
`--restricted-workspace --disable-update-check`. Provide the credential through the CLI's
existing environment reference. The transport authenticates upstream with the Messages
`x-api-key` header and omits it from audit records.

The transport supports text and client function definitions. It refuses media, server tools,
beta request bodies, token-count routes, and tool-result continuations. It buffers a bounded
event stream and passes it to the client only after validating the response. Each physical
attempt consumes its worst-case reservation, even after a failure or timeout. The audit stream
reports numeric bounds and token counts. It does not substitute an estimate for an invoice.
The ceiling applies to one transport process. Stop it when the CLI run ends.

No production contract is bundled. Run the synthetic proof with
`pnpm exec vitest run scripts/__tests__/cli-replay-live.test.mjs scripts/__tests__/cli-replay-spend.test.mjs`.
