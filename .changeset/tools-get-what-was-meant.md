---
'@robota-sdk/agent-core': minor
---

A tool is called without the parameters a model left out by writing `null`. A strict provider makes every optional property nullable and has the model write `null` for it, and `FunctionTool` then refused the call against the tool's own schema. Now a `null` for a property that is not required, and that the schema does not let be null, is left out at every depth before the parameters are judged and handed on. `omitAbsentProperties` (new) does it for any value and schema, and with `undeclared` also drops properties the schema neither declares nor speaks of.

`validateAgainstJsonSchema` names the choices when a value is not one of them, holds a boolean to its `enum`, says what is wrong with a value of a nullable node without listing the null branch, and no longer takes a name every object has, such as `constructor`, for a declared or given property.
