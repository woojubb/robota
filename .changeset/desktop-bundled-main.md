---
'@robota-sdk/agent-app': patch
---

A desktop app built for a product with its own package scope starts again. Its main process now ships as one bundle, so each SDK package it uses loads once, under one identity, instead of from packaged directories that held only one of the two names it is required by.
