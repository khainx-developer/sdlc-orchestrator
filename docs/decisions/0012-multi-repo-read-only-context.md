# 0012 Multi-repo: read-only context, child tasks for changes

Status: Accepted (recorded later from [architecture.md](../architecture.md#decisions-and-when-to-revisit-them))

## Context

A task can need code from more than one repo, and sometimes it changes more than one.

## Decision

Other repos give read-only context to a task. A change in another repo becomes a child task.

## Why

Each task keeps one write target: one branch and one PR.

## Revisit when

Cross-repo changes become the norm.
