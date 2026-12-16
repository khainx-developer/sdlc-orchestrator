# 0018 A review that asked for changes is a tier floor

Status: Accepted (extends [0014](0014-model-tiers-chosen-by-evidence.md))

## Context

The only escalation to a stronger model was a test failure on an earlier try. A review that asked for changes sent the task back to implementation, but the next coding session could still run on the same weak tier that produced the change the review rejected.

## Decision

1. A task with at least one review cycle whose action is `retry_coding` has a new floor: `a review asked for changes on an earlier try`. Like the other floors it gives the `large` tier.
2. The rule is in `tierFloors` in `src/shared/tier.ts`. The engine reads the count through the port `reviewRetries`.

## Why

- A rejected change is evidence that the tier was too weak, as a failed test is. Rules live in code, so the escalation is a floor, not a prompt.
- Rejected: raise only one step (small to medium). The floors all mean `large`, and one more rule with a different meaning would be harder to test and explain.

## Revisit when

- Reviews on `large` often ask for changes again. Then the floor costs more than it helps.
- A review's findings can be graded, so that only serious ones escalate.
