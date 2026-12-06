# agent-server

## Purpose

The server Robota deploys: `@robota-sdk/agent-platform` composed with the Robota capabilities and configured entirely from the environment. It is a reference composition; a deployment with other needs composes the same packages itself instead of changing this app.

## Contract

- The standalone role serves the gateway, the console and an in-process executor; with a database path it keeps its data in SQLite, otherwise in memory.
- The executor role serves only the dispatch endpoint and reaches its data host through the internal token and data URL.
- Every secret (operator token, internal token, provider key) comes from the environment and is never logged.

## Non-goals

- No hosting-specific code: platform bindings such as a worker or a data host on another runtime are their own compositions of the packages.
