---
'@robota-sdk/agent-plugin': minor
---

These limits of the plugins are refused, with a `ConfigurationError` that names the option, when the plugin is made and they are not a whole number of milliseconds from 1 to 2147483647: `timeout` of a webhook endpoint and `batching.flushInterval` with batching on, `flushInterval` of `LoggingPlugin`, `flushInterval` and `aggregationInterval` of `UsagePlugin`, `saveInterval` of `ConversationHistoryPlugin`, and `retryDelay` of `ErrorHandlingPlugin`. `Infinity` or a number above the longest used to end a webhook request at once and to run a periodic save or flush every millisecond.

`RemoteLogStorage` and `RemoteUsageStorage` refuse such a request timeout, and `RemoteUsageStorage` such a flush interval. A request timeout of zero is still no limit; a negative number and `NaN` no longer are. `WebhookHttpClient.sendRequest` rejects for such an endpoint `timeout` before it sends anything.

The delay of an exponential backoff stops doubling at 2147483647 milliseconds. A longer one retried at once.
