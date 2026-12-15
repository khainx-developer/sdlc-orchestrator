# 0002 Stage documents are Markdown files

Status: Accepted (recorded later from [architecture.md](../architecture.md#decisions-and-when-to-revisit-them))

## Context

Each stage hands its output to the next stage. The output must be readable and editable by a person.

## Decision

Stage documents are Markdown files. Their metadata is in SQLite.

## Why

A person can read and edit a stage document, and the next stage reads the edited version.

## Revisit when

Never expected.
