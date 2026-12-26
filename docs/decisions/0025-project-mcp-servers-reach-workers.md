# 0025 A project's own MCP servers reach its worker sessions

Status: Accepted

## Context

A team may run an MCP server that knows its code or documents. Workers could not use it unless each person configured it in each AI tool.

## Decision

1. The user adds servers per project with `sdlc-orchestrator mcp add`. The chat agent cannot.
2. The server writes them to a session file, allows their tools and adds the usage note to the worker prompt.
3. Claude Code and Copilot only. Verify and assessment sessions never get them.

## Why

- Setup belongs to the CLI.
- Verify sessions run on a short allow list that must stay short.

## Revisit when

- A server's write tools cause harm from a read-only session.
