---
'@robota-sdk/agent-cli': patch
---

`--http-port 0` and `--observer-port 0` are accepted: the system picks a free port, and the line on stderr that says the listener serves names the bound address.
