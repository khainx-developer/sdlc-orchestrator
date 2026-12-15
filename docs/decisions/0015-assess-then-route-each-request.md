# 0015 Every request is assessed and rewritten before any dispatch, and a router picks its route

Status: Accepted (extends [0014](0014-model-tiers-chosen-by-evidence.md))

## Context

Every task goes through the same pipeline. The policy has one heavy and one light pipeline, chosen by two triage flags, and the chat agent sets those flags by reading the request. A small change still goes through the stages it does not need, and a vague request reaches the worker as written. Dispatch is not preceded by any recorded assessment, so the server cannot tell whether the request was judged at all.

## Decision

1. **Assessment is mandatory.** Before the first dispatch of a task, a small model assesses the request in a read-only triage dispatch. The server refuses any other dispatch of that task until the assessment is recorded. A failed or unparsed assessment is recorded as such, and the task goes to the full route.
2. **The assessment rewrites the request.** It returns a normalized request: goal, acceptance criteria, out-of-scope items and open questions. The original text is kept verbatim next to it. The rewrite is shown to the user for approval at intake. Nothing is dispatched on a rewrite the user has not approved.
3. **The router picks one named route.** A route is an entry in `policy.json`: a list of stages, a model tier and a dispatch kind. Routes are `full`, `light`, `direct` (one coding dispatch with its tests) and `answer` (analysis only, no code). The router is a pure function in the domain. It takes the assessment, the triage flags and the policy, and returns `{ route, tier, reasons }`. The model never names a stage, and it cannot make up a route.
4. **Floors override the router.** `breaking`, `not reversible`, an unapproved rewrite, a missing assessment and a test failure on an earlier try all send the task to `full` on the large tier, as in [0014](0014-model-tiers-chosen-by-evidence.md).
5. **Gates still apply.** A route skips only the stages its policy entry leaves out. Every transition still goes through `Workflow.transition` and `Gates.blockReason`. The scope check and frozen tests still run on any coding dispatch.

## Why

- The stages a task needs depend on the task. Fixed routes that the server enforces cut the cost of small work, and keep the full route for risky work.
- A model that rates its own work is optimistic, so the floors and the recorded outcome decide, not the rating alone.
- Making the assessment mandatory gives every dispatch a recorded reason. It also gives the data that the step-1 log in issue #73 needs.
- The rewrite is the user's requirement, so the user approves it. A model cannot quietly change what is asked. This is the human decision the rules already require for requirements.
- Named routes in the policy keep the rule in code and in a file the server validates, not in a prompt. This follows [AGENTS.md](../../AGENTS.md).
- Rejected: let the model choose stages directly. It could skip a gate or invent a route. Rejected: skip the user's approval of the rewrite. A wrong rewrite would then reach the worker with no check.

## Revisit when

- Most `direct` or `answer` routes end in a retry or a stage sent back, so the router skips work it should not.
- Users reject most rewrites. Then the assessment is not worth its cost at intake.
- Autopilot needs unattended intake. Then a rule for auto-approving a rewrite must be designed, and it must stay in code.
