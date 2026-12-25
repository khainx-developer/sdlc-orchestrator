# 0023 Ask only on risky requirements and plans, and take suggested answers otherwise

Status: Accepted. Its risky-only requirement gate is replaced by [0024](0024-approve-requirement-and-design-by-default.md).

## Context

A chat run stopped for a person in two places that a calm task does not need. An open question stopped the pipeline even when the document itself suggested an answer, while an autonomous run already took those suggestions. And the requirement had no gate at all, so a risky task reached its plan with a requirement nobody had to approve. The plan gate for risky tasks already existed.

## Decision

1. `policy.json` gets a gate on the requirement stage, `when: risky`, the same shape as the plan gate. A risky task needs the human's approval to leave the requirement, and a revision voids it.
2. `policy.json` gets `interactive_answers`: `accept_suggested` (the default) or `ask`. With `accept_suggested`, `advance_task` takes every suggested answer in an open-questions list, records each as an edge case and a decision in the document, and goes on. Questions with no suggestion still wait for the human.
3. The same never-autonomous rules as an unattended run decide when a task is too risky to do this: a breaking or irreversible change, or a task, plan or document that mentions one of the `autonomy.never_autonomous` keywords. Such a task still asks.
4. The verification stage, waivers, the review start and the merge are unchanged.

## Why

- Rules live in code: the check is in `src/plugins/sdlc/workflow/default-answers.ts` and the gate is policy, not a line in the prompt.
- It reuses one definition of risk (`never_autonomous`) instead of adding a second one.
- Every taken answer is logged and visible in the document, so a person can read it afterwards and revise the document to change it.
- Rejected: auto-approve a risky requirement after a timeout. A risky task is where a wrong requirement costs most.

## Revisit when

- A taken suggestion turns out wrong often enough that people turn `interactive_answers` to `ask`.
- The keyword list lets a risky task through, or stops too many calm ones.
