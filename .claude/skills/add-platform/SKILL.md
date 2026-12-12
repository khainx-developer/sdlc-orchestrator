---
name: add-platform
description: Add or change a built-in AI platform (a worker CLI) in this repo's adapter layer.
---
# add-platform

1. Add one entry to `src/ai-runtime-adapter/platforms/platforms.ts`: `id`, `command`, `enforcesReadOnly`, `promptVia`, `loadsRepoInstructions`, `supportsAddDir`, `build` (it receives a `permission`, `read-only` or `read-write`), `parseOutput`, and `parseUsage` if the CLI reports tokens.
2. Add its id to `src/config/builtin-platforms.ts`.
3. If the CLI cannot enforce read-only analysis, set `enforcesReadOnly: false`. The git check after the session still applies; never remove it.
4. Test with a fake CLI script as in `src/test/dispatch.test.ts`. Never call a real AI CLI in a test.
5. Update `docs/configuration.md`, `docs/cli.md` (the `--platform` values) and `clients/README.md` if the install flow changes.
6. `npm test`.
