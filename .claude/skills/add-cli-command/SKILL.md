---
name: add-cli-command
description: Add or change a sdlc-orchestrator CLI command or setting in this repo.
---
# add-cli-command

1. Create or extend a file in `src/cli/commands/`. It parses arguments and calls a domain or `src/config/config-edit.ts`; no rules in the command.
2. Route it in `src/cli/index.ts` with a lazy `await import(...)`, like the neighbouring cases.
3. Add its usage line to `src/cli/help.ts`.
4. A setting also needs `src/config/config.ts` (type, default) and a test with a temporary `SDLC_DATA_DIR` / `SDLC_CONFIG`. Setup stays a CLI job; the chat agent can read configuration but must not change it.
5. A hook is added only by the CLI, never by the chat agent or a repo file.
6. Update `docs/cli.md` and, for a setting, `docs/configuration.md`.
7. `npm test`.
