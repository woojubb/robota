---
'@robota-sdk/agent-app': patch
---

When the desktop app asks whether to trust a folder, it names the folder as the CLI writes it out for a person. A character in the path that hides or moves text, such as a right-to-left override, now shows as `<U+202E>`. The approval still goes to the exact path.
