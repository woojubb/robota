---
'@robota-sdk/agent-core': patch
'@robota-sdk/agent-provider': patch
---

A provider call is no longer cut off after 120 seconds while its stream is alive. Every stream event a provider reports through `onProviderNativeRawPayload` counts as activity for the idle timeout, and so does whatever arrives on the connection of an adapter that reports it through the new `onConnectionActivity` chat option. The Anthropic provider does: while a model thinks without showing it, the API sends only `ping` events, which the vendor SDK drops. A provider that withholds both is still judged by its reply and reasoning text.
