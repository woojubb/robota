---
'@robota-sdk/agent-tools': patch
---

A shell line that starts only programs named in the sandbox's `excludedCommands`, joined by `&&` or
`;` in plain words and quotes, such as `git add . && git commit -m "fix"`, runs outside the sandbox
like a line that starts one of them. When a protected entry like `.git` refuses a confined command's
write, the output says that the line was confined and, with `git` excluded, how to send the git
command, instead of leaving an error that reads like a broken repository.
`ICommandInvocation.afterExit` receives the command's output.
