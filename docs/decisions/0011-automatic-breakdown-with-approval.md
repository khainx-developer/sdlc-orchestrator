# 0011 Big stories are split automatically, and a person approves the split

Status: Accepted (recorded later from [architecture.md](../architecture.md#decisions-and-when-to-revisit-them))

## Context

A large story is hard to review as one change.

## Decision

The orchestrator splits big stories into children for review (breakdown). The server refuses to start the children until a person approves the split.

## Why

Over-splitting and never splitting both cost time. A human checks where the cut is.

## Revisit when

Review shows that the splits are usually accepted unchanged.
