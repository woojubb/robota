---
'@robota-sdk/agent-ui-terminal': patch
---

A program that takes over the terminal (`/shell`, `/editor`) starts only when the TUI has let go of the keyboard. The TUI allowed itself a fixed 50 ms for that, so on a slow machine the first keys could go to the TUI instead of the program.
