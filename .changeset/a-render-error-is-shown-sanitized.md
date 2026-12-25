---
'@robota-sdk/agent-ui-terminal': patch
---

An error thrown while the terminal interface renders is shown with its message sanitized, so outside text it quotes can no longer put a disguised link on the terminal. The interface ends as before, and the caller gets the same error. The screen lists the places the error came through and no longer prints lines of the source file.
