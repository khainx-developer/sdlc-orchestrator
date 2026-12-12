---
name: add-mcp-tool
description: Add or change an MCP tool in the workflow-state or dispatch server of this repo. Use when a tool name, argument, description or result changes, or a new tool is needed.
---
# add-mcp-tool

Rules first: read `AGENTS.md`. The rule goes in a domain; the tool only calls it.

1. Put the behaviour in a domain method (`src/plugins/sdlc/workflow/` for workflow-state, `src/plugins/sdlc/dispatch/`, `src/plugins/sdlc/knowledge/` for dispatch). Add the check there, so the CLI and tests reach it too.
2. Register the tool in the matching group file under `src/mcp/workflow/` or `src/mcp/dispatch/`. Schema with `zod`, a clear description, body `run(() => domain.method(...))`. Add a new group only if no file fits, and wire it in that folder's `server.ts`.
3. Do not put a gate, limit or check in the tool body or in `orchestrator-agent/SYSTEM_PROMPT.md`.
4. Add a test in `src/test/` that calls the domain method and shows the refusal for the bad case.
5. Update `docs/mcp-servers.md` (name, arguments, message). If the agent must know about the tool, mention it in the playbook or prompt after the server enforces it; the installed agent copies update only after `sdlc-orchestrator install --target <tool>`.
6. `npm test`.
