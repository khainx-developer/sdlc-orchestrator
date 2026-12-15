# 0010 Dispatches are asynchronous and polled

Status: Accepted (recorded later from [architecture.md](../architecture.md#decisions-and-when-to-revisit-them))

## Context

Worker sessions run on many platforms, and some take a long time.

## Decision

Every dispatch is asynchronous. The caller polls for the result.

## Why

One model works for every platform. There is no separate synchronous mode to maintain.

## Revisit when

Never expected.
