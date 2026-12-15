# 0008 The AI review is read-only and advisory

Status: Accepted (recorded later from [architecture.md](../architecture.md#decisions-and-when-to-revisit-them))

## Context

An optional AI review can check a branch's diff before a person decides.

## Decision

The review is a read-only dispatch given the branch diff. It runs on `default_platform`, unless a `review` platform or model is set. It only advises.

## Why

A model reviewing its own work shares its blind spots. A different platform or model gives a real second opinion, and the result says whether the review was independent. The human still decides.

## Revisit when

Reviews approve every time, or the reviewer is the same platform and model as the coder (the result says so). Measure it with `sdlc-orchestrator reviews stats`, which counts tasks the human sent back after an approval.
