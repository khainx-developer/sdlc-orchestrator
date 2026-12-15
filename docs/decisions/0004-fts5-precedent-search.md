# 0004 Precedent search uses FTS5, not embeddings

Status: Accepted (recorded later from [architecture.md](../architecture.md#decisions-and-when-to-revisit-them))

## Context

A new request should find past decisions and edge cases that look similar.

## Decision

Use SQLite FTS5 full-text search over past documents and edge cases. Do not use embeddings.

## Why

It is free and needs no new infrastructure, and the corpus is small. `search_precedent` logs zero-hit queries, so a miss can be seen.

## Revisit when

`list_zero_hit_searches` shows that keyword search often misses similar cases described in different words.
