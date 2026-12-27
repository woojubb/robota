# @robota-sdk/agent-gui-web — docs

Build both renderers with `build`, or select `build:desktop` or `build:cli-browser` for one.
The desktop installer and npm CLI consume their respective output directories.

```bash
pnpm gui:dev                                             # page and configured CLI --serve from source, hot reload
pnpm gui:dev --scripted                                  # deterministic sidecar, no model
pnpm --filter @robota-sdk/agent-gui-web build && pnpm --filter @robota-sdk/agent-gui-web test:e2e
```

| Document             | Purpose                                                       |
| -------------------- | ------------------------------------------------------------- |
| [SPEC.md](./SPEC.md) | Scope, boundaries, dependencies, build — the package contract |
