# 0001 State in SQLite

Status: Accepted (recorded later from [architecture.md](../architecture.md#decisions-and-when-to-revisit-them))

## Context

The orchestrator must store task state, and the state must survive restarts and stay consistent when several servers write to it.

## Decision

Store state in SQLite, using Node's built-in `node:sqlite` (Node 22.5+).

## Why

Transactions, one file, and no native packages to install. This keeps the runtime dependencies to `@modelcontextprotocol/sdk` and `zod`.

## Revisit when

Several people need one shared orchestrator.
