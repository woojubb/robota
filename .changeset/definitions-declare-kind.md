---
'@robota-sdk/agent-core': minor
'@robota-sdk/agent-framework': minor
'@robota-sdk/agent-product': minor
---

A provider definition declares its execution kind and, through `credentialRequirement.held`, that its profile names where the secret lives and never holds its text. `createProviderFromConfig` refuses a provider whose kind differs from the declaration, so a managed-run definition must declare `executionKind: 'managed-run'`, and refuses a profile that holds the secret text. The profile write and the settings check refuse plaintext for such a definition, and the setup prompt asks for an environment reference as it does under an organization policy. `credentialMustBeReference` answers that one question for every caller.
