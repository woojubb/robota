---
'@robota-sdk/agent-cli': patch
---

`--goal-max-iterations` and `--max-turns` each refuse a value that is not a positive whole number, before anything runs, and the message names the option that was given. `0`, a negative number, `1.5`, `1e3`, `3x`, `abc` and an empty value are refused; previously `--goal-max-iterations 0` was reported as an invalid `--max-turns`, and `1.5`, `1e3` and `3x` were cut to `1`, `1` and `3`. A valid value, `05` included, works as before.
