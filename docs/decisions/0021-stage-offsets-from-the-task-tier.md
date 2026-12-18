# 0021 A stage runs a fixed offset from the task tier

Status: Accepted (extends [0014](0014-model-tiers-chosen-by-evidence.md))

## Context

The assessment gives one tier for the task, and every session ran on it. The stages do not need the same strength: gathering the requirement is cheap, while the design, the plan, a bug's root cause and the review decide what every later stage does.

## Decision

1. `chooseTier` still returns the task tier. The pure function `stageTier` in `src/shared/tier.ts` moves it by a fixed offset for the session's role and clamps it to `small`..`large`. The offsets are in `STAGE_OFFSETS`: `requirement` -1, `design` +1, `plan` +1, `bug-analysis` +1, `review` +1, `test-authoring` 0, `coding` 0.
2. A task tier that comes from a floor stays `large` for every role. An offset never lowers a floored task.
3. The engine applies the offset for each dispatch and for the review. The review gets the tier through `ReviewStart`.
4. A session started by hand through `dispatch_analysis_task` or `dispatch_review_task` gets the same offset from the task's last recorded tier (`skillTier`, with the skill mapped to its role in `SKILL_ROLES`). The record keeps whether the task was floored, so a floored task stays `large` on that path too.
5. A read-only session with no recorded task tier does not fall back to `large` when its skill has a cheap default: `triage-analysis` runs on `small`, and the knowledge skills (`module-analysis`, `conventions`, `domain-rules`, `decision-mining`, `claim-verification`, `edge-case-review`) on `medium`. Any other skill with no tier still runs on `large`.
6. The `tier` record in `assessment-log.jsonl` keeps `tier` as the task tier and adds `stage` and `stage_tier`, so `assessments --by-tier` still groups by task tier.

## Why

- Reading the ticket is the cheapest work, and a human approves the requirement before anything builds on it. The design, plan and review are where a weak model costs the most.
- The assessment stays the one estimate. The offsets are a small table in code, with tests, and no per-role model setting comes back ([0017](0017-models-only-from-tier-groups.md)).
- The review is never below the coder, so [0016](0016-review-and-verify-follow-the-task-tier.md) still holds.
- Rejected: a per-stage estimate from the assessment model. It is noisy and there is no evidence yet to trust it.

## Revisit when

- `assessments --by-tier` shows the requirement stage on a lower tier fails its gate or needs more revisions.
- The offsets need to differ by repo, or the assessment can suggest a tier per stage with evidence behind it.
