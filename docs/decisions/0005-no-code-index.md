# 0005 No code index or codemap

Status: Accepted (recorded later from [architecture.md](../architecture.md#decisions-and-when-to-revisit-them))

## Context

Analysis sessions need to find code. A code index could help them.

## Decision

The orchestrator keeps no code index or codemap. Structure notes belong in the repo's own instruction files.

## Why

An index goes stale unless it is invalidated continuously. Keeping it correct costs more than it saves.

## Revisit when

Analysis sessions spend most of their time locating code. Check `duration_ms` in a dispatch's `meta.json`. If so, the planned option is a read-only `code-index` MCP server that we run, tracked as a GitHub issue.
