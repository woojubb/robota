---
'@robota-sdk/agent-ui-terminal': patch
---

In a session this terminal runs itself, a turn stopped with Esc leaves its partial answer and the "Interrupted by user." line on screen. They were missing until the next turn ended, and then the partial answer was never printed and the next prompt was printed twice.
