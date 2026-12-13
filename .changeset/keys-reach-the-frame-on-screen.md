---
'@robota-sdk/agent-ui-terminal': patch
---

A key typed the moment the screen changes is no longer taken by what the screen showed before. Ink attaches a key listener only in a pass after the commit that shows its component, so a prompt typed as the composer came back after an interrupt, a queued prompt or a closed overlay could vanish, and an answer typed as a question appeared went to the composer it had replaced. In the app, the stdin proxy now keeps keys from such a frame until the listeners match it, in order and with a paste left a paste.
