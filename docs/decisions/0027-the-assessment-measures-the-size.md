# 0027 The assessment measures the size of a task, and there is no separate triage session

Status: Accepted (extends [0015](0015-assess-then-route-each-request.md))

## Context

Two read-only sessions looked at the repo for every new task. `triage-analysis` ran before the task existed and counted files and precedent. `assessment-analysis` ran right after it and rated difficulty and risk. Both searched for the same code on the same small model.

## Decision

1. The assessment also returns `files_affected` (an integer) and `has_precedent` (true or false). The `triage-analysis` skill and the `triage_dispatch_id` argument of `create_task` are removed.
2. `create_task` places the task on the flags from the text alone. When the assessment is recorded and no work has started, the server replaces the two guesses with the measured numbers, keeps the guesses next to them and applies the size limits of `policy.triage`. A light task that turns out to be big moves to the full route.
3. This holds in every routing mode and for bugs. A hotfix keeps its route. The size can only make the route heavier, except with `routing: assessment`, where the router chooses as before.
4. An answer without the two numbers is still accepted. The size rules then do not apply, as when no triage session ran.

## Why

- One session less for each new task, with the same rule in the same place: the server.
- The measurement now always runs. Before, the agent had to remember to start it.
- Rejected: take the size from the assessment only with `routing: assessment`. The default mode would then lose its size rule without anyone noticing.

## Revisit when

- `triage-log.jsonl` shows the measured numbers are often far from the files the coding session changed. One session may then be doing too much.
- Many assessments are `unparsed` because of the two new fields.
