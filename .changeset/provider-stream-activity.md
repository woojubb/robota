---
'@robota-sdk/agent-core': patch
---

Every stream event a provider reports through `onProviderNativeRawPayload` counts as activity for the idle timeout. A model that thinks for a while without showing it, or writes a long tool input, is no longer cut off after 120 seconds although its stream is alive. A provider that withholds those reports is still judged by its reply and reasoning text.
