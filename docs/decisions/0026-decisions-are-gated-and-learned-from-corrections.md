# 0026 Project decisions are checked by the server and learned from corrections

Status: Accepted

## Context

A rule such as "write orders only through the order service" had no binding home. Learnings exclude rules about the code, repo instructions wait for a commit, and a knowledge page is only an index line. All of them are text a session may overlook, and nothing checked that a requirement or a plan respected them, so a corrected mistake could come back in the next task.

## Decision

1. A new store, `decisions/`, holds numbered rules per project (`D1`), workspace (`W1`) or for all projects (`G1`). Only the user puts one in force or retires it.
2. The server puts every decision in force into every session, above learnings, knowledge pages and repo instructions.
3. A requirement, design or plan must account for each ID in its `Decision Check` section. The server refuses to move the task on otherwise, and the engine sends the document back with the missing IDs. Breaking a decision needs the user's own answer; no suggested answer is accepted for it.
4. When the server sees that a task was corrected, it starts one read-only `lesson-mining` session at the review stage. Its proposals are parked as memory candidates and bind nobody until the user approves them. `lesson_mining: false` in `policy.json` turns this off.

## Why

- Code can check that a document answers for every rule; a worker is needed only to judge how, and to word a new rule.
- A correction is the cheapest evidence of a missing rule, and a task without one costs no extra session.
- Writing rules straight from worker output was rejected: that text can be planted ([0006](0006-plain-markdown-learnings.md)).
- Narrowing the list to the "relevant" decisions was rejected: a wrong guess hides a rule without anyone noticing. A cap of 30 keeps the list readable instead.

## Revisit when

- Documents keep claiming `follows` and the review finds the decision broken: add checks on the diff itself.
- Projects reach the cap of 30 with rules that are all still needed.
