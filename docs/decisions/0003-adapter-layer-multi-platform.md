# 0003 Multi-platform through an adapter layer

Status: Accepted (recorded later from [architecture.md](../architecture.md#decisions-and-when-to-revisit-them))

## Context

Worker sessions run on different AI CLIs, and the orchestrator should not depend on one vendor.

## Decision

Each platform is reached through an adapter layer. Skills are injected into the prompt.

## Why

The same skill runs the same way on every platform, and it gets one content-hash version.

## Revisit when

A platform cannot be driven headlessly.
