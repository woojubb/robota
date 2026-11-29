---
'@robota-sdk/agent-product': patch
---

A connector's name is judged by the secret value it carries, like attention words and case text, instead of by the vocabulary of secrets, so a plain name such as "token-refusal-test" is kept. The value check `carriesSecretValue` now sets aside a long hyphen-joined name part by part, blanking each set-aside part letter for letter so a credential shape that runs through it is still refused; an identifier joined by underscores, such as a credential variable's name, keeps its vocabulary as before.
