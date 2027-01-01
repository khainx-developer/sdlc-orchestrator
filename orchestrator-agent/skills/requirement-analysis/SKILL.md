---
name: requirement-analysis
description: Stage skill (read-only). Turns a ticket or ad-hoc request into a requirement artifact. Answers "what", never "how".
---
# requirement-analysis

Inputs you receive: raw ticket/ad-hoc text and the triage flags. Explore the repo read-only only to understand current behaviour.

Rules
- Answer WHAT and WHY. Never propose a design or implementation.
- If something is ambiguous, list it under Open Questions. Do not silently pick an answer.
- Every assumption you had to make goes under Assumptions.
- Acceptance criteria must be testable statements: each names an input or situation and an observable result, with the number, the exact text or the status it should have. "The page is fast" is not a criterion; "the page loads in under 2 seconds with 100 rows" is. The server refuses to move a requirement on while it has no criteria, a criterion with only a vague word, or an unanswered open question.
- Decision Check: for `follows`, say which scope item, criterion or assumption respects it.
- A decision that limits what may be built belongs in Scope or the Acceptance Criteria as an observable result; the how stays in the decision and is left to the design and plan.

Output: only this template, nothing before or after.

```
# Requirement: <short title>

## Problem Statement
<one short paragraph>

## Goal
<one or two sentences>

## Scope
### In
- ...
### Out
- ...

## Acceptance Criteria
1. <testable statement>
2. ...

## Assumptions
- ...

## Decision Check
- **D1** — follows|not applicable|conflict — <how the requirement respects it, why it does not apply, or the question ID>
(one line per ID listed under PROJECT DECISIONS; omit this whole section if the input has none)

## Open Questions
- **Q1.** <the question, one plain sentence>
  - Why it matters: <what changes depending on the answer>
  - Suggested default: <your best proposal, or "none">
- **Q2.** ...
(Write "None." if there are none. Keep the `- **Q1.**` label format exactly: tooling reads it. A reader will answer these in chat, so each must stand on its own without the rest of the document.)

## Suggested repo-instruction additions
- ...   (omit this whole section if there is nothing)
```
