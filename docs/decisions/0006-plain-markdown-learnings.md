# 0006 Learnings are plain per-repo Markdown

Status: Accepted (recorded later from [architecture.md](../architecture.md#decisions-and-when-to-revisit-them))

## Context

Learnings are notes about the team. They are injected into every dispatch, so a bad note would reach every later session.

## Decision

Learnings are plain per-repo Markdown, read whole. A dispatch's output never writes them.

## Why

A hostile ticket or file must not be able to plant text that is injected into every later session. A learning is written only on a person's say-so (see [learnings.md](../learnings.md)).

## Revisit when

Several teammates share one setup. Learnings are per machine, not visible to the team.
