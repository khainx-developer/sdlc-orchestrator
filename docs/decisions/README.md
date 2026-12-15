# Decision records (ADRs)

Each file records one design decision: what was decided, why, and when to revisit it. [architecture.md](../architecture.md) describes how the system is built now. This folder says why it is built that way.

## Format

- File name: `NNNN-short-title.md`, with a four-digit number. Numbers are never reused.
- Status: `Accepted`, `Superseded by NNNN`, or `Rejected`.
- Sections: Status, Context, Decision, Why, Revisit when.

An accepted ADR is not edited to change the decision. Write a new ADR that supersedes it, and change the old one's status to `Superseded by NNNN`. The old file stays, so the history is kept.

## Index

The table in [architecture.md](../architecture.md#decisions-and-when-to-revisit-them) links each ADR.

## Template

```markdown
# NNNN Title

Status: Accepted

## Context

What problem or choice came up, in two or three sentences.

## Decision

What was decided, in one or two sentences.

## Why

The reasons, and what was rejected.

## Revisit when

The observable sign that should reopen this decision.
```
