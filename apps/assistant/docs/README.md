# Running the assistant

Everything below is for whoever operates the service. What it promises is in [SPEC.md](SPEC.md).

## Locally

`pnpm --filter robota-assistant dev` builds the page and serves both on port 8798. With `DEV_SHOW_CODES=1` in
`.dev.vars` the sign-in code is printed instead of mailed.
