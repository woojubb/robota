---
'@robota-sdk/agent-cli': patch
---

On Windows, a hosted posture is now refused with the reason: it needs a Linux or macOS host. Before, the refusal blamed the deployment file. An external event grant file that is a link is now refused on Windows too, as on other platforms; before, it was followed. On Windows the external event audit trail of a supervised session rotates when it is full; before, every record after that was dropped.
