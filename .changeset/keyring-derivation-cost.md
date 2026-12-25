---
'@robota-sdk/agent-keyring': patch
---

`createKeyring` and `changePassphrase` take an optional `scrypt` cost for the passphrase slot they write, for a host whose hardware cannot carry the default. The default stays N 2^17, r 8, p 1. The chosen cost passes the check an unlock applies to a stored slot, so it cannot go below N 2^15, r 8, p 1, and a refusal (`kdf-parameters-out-of-bounds`) now names the bound it broke.
