---
'@robota-sdk/agent-tools': patch
---

`Grep`'s `glob` selects the files its description promises. A glob without a folder part matches the file name in any folder, so `*.{ts,tsx}` selects both extensions. A glob with a folder part is compared with the path below the searched folder, so `**/*.tsx`, `src/**/*.ts` and `**/__tests__/**` select what they say. A leading `!` excludes the files the rest of the glob matches. Previously a glob with a folder part, braces or a `!` matched nothing and the result was reported as `(no matches)`.
