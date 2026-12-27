# @robota-sdk/agent-ui

## 0.1.0
### Minor Changes

- 48df4fe: Find a session by its name, first request title, latest reply preview or ID in the sidebar or terminal resume picker. Filter a live directory to see which sessions are working or waiting for input. Custom renderers can share the same rules through `filterSessionSummaries` and `sessionActivity`.
- 97859f1: Share answer selection and message composition across renderers. Checklists ignore unavailable defaults, respect the selection limit and submit in option order. A new question starts with its own choices even when the previous identifier is reused.
