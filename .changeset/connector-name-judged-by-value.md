---
'@robota-sdk/agent-product': patch
---

A connector's name is judged by the secret value it carries, like attention words and case text, instead of by the vocabulary of secrets, so a plain name such as "token-refusal-test" is kept. The value check `carriesSecretValue` now sets aside a long hyphen- or underscore-joined word part by part, so a compound written in that vocabulary passes while its other parts still face the shape check that refuses credential prefixes, high-entropy runs and assigned values.
