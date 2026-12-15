# 0017 Models come only from the small, medium and large groups

Status: Accepted. Supersedes the "off by default" and role-fallback parts of [0014](0014-model-tiers-chosen-by-evidence.md) and [0016](0016-review-and-verify-follow-the-task-tier.md).

## Context

0014 added tiers beside the existing per-role settings (`<role>.platform`, `<role>.model`, `<role>.model_group`, the flat `*_model` and `*_platform` keys, `review_platform`, `retry_model`) and made tier routing opt-in. Two ways to pick a model then lived side by side, and a hand-set role model could silently beat the assessment.

## Decision

1. The assessment is the only thing that picks the model for a worker session. A session runs on the first of: the platform and model named on the call, the group of the task's tier, the repo's `model`, the platform's model, the CLI default (refused by `require_model`).
2. The tiers are three model groups named `small`, `medium` and `large`. A missing tier uses the nearest defined one, the stronger first.
3. Tier routing is always on. A task with no recorded tier is treated as `large`, the safe floor.
4. The per-role settings and `retry_model` are removed. `config set` refuses them and old config files have them ignored. A retry after failed tests runs on `large` by the floors.
5. The assessment runs on `small`.

## Why

- One source of truth. Nothing in a config file can quietly override what the assessment decided.
- The tests already show the floors are enough for retries, so a separate retry model is redundant.
- Rejected: keep roles as an override. It is the hardcoding this removes, and `--model` or `--platform` on a call is still the escape hatch.

## Revisit when

A team needs a fixed model for one kind of work, for example a browser-capable model for verify, and a call-level override is too clumsy.
