---
'@robota-sdk/agent-cli': patch
'@robota-sdk/agent-app': patch
---

The desktop app ships its own renderer and platform runtime. It runs without a separate CLI installation. The npm CLI includes an optional local browser view for `--serve --open`. The standalone terminal executable now explains when the view is unavailable before starting a server.
