# 0016 The review and verify sessions follow the task's tier

Status: Accepted. Amends [0014](0014-model-tiers-chosen-by-evidence.md). Its role-group fallback and the `tier_routing` switch are superseded by [0017](0017-models-only-from-tier-groups.md).

## Context

0014 tiered the stage, test-writing and coding sessions only. The independent review and the verify session kept their own role groups, so those two models were still chosen by hand and did not follow the assessment.

## Decision

1. With `tier_routing` on, the review and the verify session run on the model group of the tier last recorded for the task (the `tier` record in `assessment-log.jsonl`). That is the tier of its coding sessions, so the reviewer is never weaker than the coder.
2. A task with no recorded tier, a tier with no group, or `tier_routing` off keeps the `review` and `verify` role groups as before.
3. A platform or model named on the call still wins.
4. The independence check is unchanged: the review prefers a member whose platform or model differs from the coder's, and says so when none does. Put a different platform or model in each tier group if you want that guarantee.

## Why

- The assessment is the one place that estimates how hard and how risky a task is. Review and verify should use that estimate, not a second hand-set choice.
- Reading the stored tier keeps the dispatch layer free of the workflow layer, and covers both the engine and the direct `dispatch_review_task` and `dispatch_verify_task` calls.
- Rejected: a separate review tier. It is the hardcoding this removes.

## Revisit when

Reviews on the `small` tier miss findings that the `large` tier finds on the same tasks.
