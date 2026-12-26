---
'@robota-sdk/agent-provider': minor
---

`BytedanceProvider` refuses a `timeoutMs` that is not a whole number of milliseconds from 1 to 2147483647, with a `ConfigurationError`, when it is made. Zero, a negative number, `NaN`, `Infinity` and a number above the longest used to end every request at once. Leave the option out for 60000.
