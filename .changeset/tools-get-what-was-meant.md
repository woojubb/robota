---
'@robota-sdk/agent-core': minor
'@robota-sdk/agent-mcp': patch
---

A tool is called without the parameters a model left out by writing `null`. A strict provider makes every optional property nullable and has the model write `null` for it, and `FunctionTool` then refused the call against the tool's own schema. Now a `null` for a property that is not required, and that the schema does not let be null, is left out at every depth before the parameters are judged and handed on. `settleAgainstJsonSchema` (new) returns the value as it was meant together with what is wrong with it; `settleWithinSteps` (new) does the same and gives up past a number of steps.

`validateAgainstJsonSchema` names the choices when a value is not one of them, holds a boolean to its `enum`, says what is wrong with a value of a nullable node without listing the null branch, and no longer takes a name every object has, such as `constructor`, for a declared or given property.

Discovered MCP tools use the same settlement when they validate and dispatch. An optional field written as `null` no longer blocks the call or reaches the MCP server when its original schema did not allow null.
