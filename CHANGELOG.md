# Changelog

All notable changes are listed here, in the [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) layout. [docs/features.md](docs/features.md) keeps a log of what shipped, one row per issue or decision, and `git log` has the full history.

## [Unreleased]

### Added

- Eval cases for the orchestrator agent: each asks for the first tool call in a given situation, to catch a playbook that is not loaded or a broken safety rule. Run them with `evals run --skill orchestrator` (costs money).
- `install --target claude` also writes a `/sdlc-orchestrator <task>` command that hands the request to the agent. Its description now tells Claude to pick the agent on its own for tickets and task ids. Rerun `install` to get both.

### Changed

- The orchestrator agent's system prompt is 31% smaller (46.8 KB to 32.1 KB). Memory handling, task kinds and bug fixes, the optional extra sessions (tests first, independent review, end-to-end and browser verification) and the repo-specific features (CI gate, PR feedback, database structure, test levels) moved into the playbooks `memory`, `task-kinds`, `optional-sessions` and `repo-features`. The text is unchanged; the agent loads each with `get_playbook` when the flow starts. Rerun `install` and open a new chat to get the smaller agent.
- Looking up dispatches (idempotency check, latest dispatch of a task, engine steps) no longer reparses every `meta.json` each time. A running server keeps each parsed record and rereads a file only when its size or modified time changes; files written in the last 2 seconds are always reread. On 348 real dispatches a scan fell from 66 ms to 17 ms in a long-running process.
- The requirement and the design now need your approval on every task that has them, not only risky ones. A risky plan still needs it too. Auto approve and autonomous runs can still approve them. An existing `policy.json` keeps its old gates; see [docs/configuration.md](docs/configuration.md) ([ADR 0024](docs/decisions/0024-approve-requirement-and-design-by-default.md)).
- On a task that is not risky, `advance_task` takes the suggested answers to open questions, logs each one and goes on. Set `interactive_answers` to `ask` in `policy.json` to keep asking ([ADR 0023](docs/decisions/0023-ask-only-on-risky-requirements-and-plans.md)).

### Fixed

- A dispatch is no longer reported as "process lost" while the server that started it is still running its checks, or still has it queued. Another server, chat or CLI reading it used to mark it failed, which could lead to a second paid session.
- Dispatch records and `config.json` are now replaced as a whole file, so another process never reads a half-written one.

## [0.1.0] - 2026-12-19

First pre-release. Install it from a clone; `package.json` is `private: true` and nothing is published to npm.

- Two MCP servers (`workflow-state`, `dispatch`), the `sdlc-orchestrator` CLI, a local dashboard and the orchestrator agent (system prompt, playbooks, skills).
- Workflow stages with approval gates, retry limits, a scope check, frozen tests and review, enforced in server code.
- Adapters for Claude Code, GitHub Copilot CLI, Cursor Agent and custom commands, plus an optional Docker runtime.
- A Codex CLI adapter for worker sessions, not yet run against the real CLI.

Known limits: Claude Code and Copilot CLI were tried only in limited manual runs on Windows; Cursor only partly; the container runtime is untried with real CLIs; state is one local SQLite file for one user. See [Project status](README.md#project-status).
