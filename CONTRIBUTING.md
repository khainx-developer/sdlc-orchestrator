# Contributing

Thanks for helping. The project is small and early, so a short issue before a large change saves time.

## Report a bug or ask for a feature

Open a [GitHub issue](https://github.com/khainx-developer/sdlc-orchestrator/issues) and pick a template. For a bug, give your OS, Node version, the AI CLI and its version, the command you ran and the output. Remove secrets and real project names first. Security problems do not go in issues: see [SECURITY.md](SECURITY.md).

## Set up a development copy

You need Node 22.5 or newer (the CI uses 22), npm and Git. To try the tool for real you also need one AI CLI (Claude Code, Copilot CLI or Cursor) signed in; tests do not.

```
npm ci
npm test
```

`npm test` builds into `dist/`, runs every test in `src/test/` with Node's built-in runner, and runs `sdlc-orchestrator evals check`. No test calls a real AI, the network or your real data folder. `npm run build` alone only compiles.

Never run `sdlc-orchestrator evals run`, a real dispatch or `autopilot start` for a contribution: they spend tokens ([docs/cost-and-evals.md](docs/cost-and-evals.md)).

## Project structure

| Folder | What it holds |
|---|---|
| `src/mcp/` | The two MCP servers (`workflow`, `dispatch`): tool schemas only |
| `src/cli/` | The `sdlc-orchestrator` command |
| `src/plugins/sdlc/` | The SDLC rules: workflow, dispatch, knowledge, engine, autopilot, evals, stores |
| `src/ai-factory-core/`, `src/ai-runtime-adapter/` | The general core and the AI CLI adapters |
| `src/config/`, `src/shared/`, `src/ui/` | Settings and redaction, shared helpers, the dashboard |
| `src/test/` | All tests |
| `orchestrator-agent/` | The agent's system prompt, playbooks and skills |
| `docs/`, `evals/`, `config/` | Docs and ADRs, skill evals, example config |

Layer rules: [docs/architecture.md](docs/architecture.md#code-layers).

## Send a pull request

1. Branch from `main`. Keep the change small and on one topic.
2. Write or extend a test in `src/test/`, then the code. A rule the server enforces needs a test that shows the refusal.
3. Run `npm test` and fix every failure. Do not skip or delete a test to get green.
4. Update the docs the change touches ([docs/mcp-servers.md](docs/mcp-servers.md) for a tool, [docs/configuration.md](docs/configuration.md) and [docs/cli.md](docs/cli.md) for a setting) and, when an issue ships, [docs/features.md](docs/features.md).
5. Search your diff for real names, keys, URLs and secrets. Examples and tests use placeholders only (`my-api`, `repo A`).
6. Open the PR and fill in the template. CI runs `npm ci` and `npm test` on Linux and Windows.

## Conventions

The full rules are in [AGENTS.md](AGENTS.md). The ones people trip on:

- A module imports only from its own layer or below. `src/test/boundary.test.ts` enforces this, the file-size limits and the domain boundaries.
- No comments in `src/`. `no-comments.test.ts` fails on any. Put reasoning in the docs or the commit message ([docs/implementation-notes.md](docs/implementation-notes.md)).
- Relative imports end in `.js`. It must run on Windows, macOS and Linux, so use `node:path` and `node:os`.
- No new dependencies unless a maintainer agreed to them in an issue.
- Rules live in server code, not in prompts. Do not move an enforcement into `SYSTEM_PROMPT.md` or a skill.
- A design decision gets an ADR in [docs/decisions/](docs/decisions/README.md).

Task recipes (add a tool, a CLI command, a platform, or edit the agent) are in `.claude/skills/`.

## AI-assisted contributions

Using an AI tool to write code or text is fine. You remain responsible for every line you submit.

- Say in the PR description that AI helped, and which tool, in one line. A PR with no mention is treated as written by you.
- Read, run and understand the change before you open the PR. Do not submit output you could not explain in review.
- Check it against [AGENTS.md](AGENTS.md); the same rules apply to AI agents and to people.
- Do not paste secrets, private code or real project names into an AI tool or into the PR.
- Do not add AI attribution trailers to commits unless the maintainer asks for them.

## License

By contributing you agree that your work is released under the [MIT License](LICENSE).
