# Changelog

All notable changes are listed here, in the [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) layout. [docs/features.md](docs/features.md) keeps a log of what shipped, one row per issue or decision, and `git log` has the full history.

## [Unreleased]

## [0.1.0] - 2026-12-19

First pre-release. Install it from a clone; `package.json` is `private: true` and nothing is published to npm.

- Two MCP servers (`workflow-state`, `dispatch`), the `sdlc-orchestrator` CLI, a local dashboard and the orchestrator agent (system prompt, playbooks, skills).
- Workflow stages with approval gates, retry limits, a scope check, frozen tests and review, enforced in server code.
- Adapters for Claude Code, GitHub Copilot CLI, Cursor Agent and custom commands, plus an optional Docker runtime.
- A Codex CLI adapter for worker sessions, not yet run against the real CLI.

Known limits: Claude Code and Copilot CLI were tried only in limited manual runs on Windows; Cursor only partly; the container runtime is untried with real CLIs; state is one local SQLite file for one user. See [Project status](README.md#project-status).
