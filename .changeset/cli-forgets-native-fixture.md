---
'@robota-sdk/agent-cli': patch
---

The CLI no longer knows the owner-local native fixture: a variable that carried a former fixture name is an ordinary variable, and a profile of the native type without an install root is refused when its provider is built, with the entry's own words for naming one.
