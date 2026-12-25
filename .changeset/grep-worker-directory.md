---
'@robota-sdk/agent-tools': patch
---

In an executable compiled by Bun, Grep runs no code that lies in the temporary directory. It starts the executable again as a plain Bun, which follows the `bunfig.toml` and `.env` of the directory it starts in, and that was the temporary directory: another account of the machine, or a command the sandbox confines to the workspace and the temporary directory, could leave code there that the next Grep ran as the user and outside the sandbox. The process starts in a system directory now, where neither can put a file.
