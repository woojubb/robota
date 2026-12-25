---
'@robota-sdk/agent-cli': patch
---

The errors the CLI prints on the terminal around a session no longer pass on the control sequences of outside text they quote, such as a provider's answer or the message of a failed attach. A link whose words hide its target, or a sequence that rewrites the line above, comes out as plain text. The words of a message, its lines and the exit code stay the same.
