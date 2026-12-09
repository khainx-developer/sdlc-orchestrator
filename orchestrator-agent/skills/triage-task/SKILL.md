---
name: triage-task
description: Orchestrator meta-skill. Computes the five triage flags consistently for create_task.
---
# triage-task

Run inline on every new task. Produce the flags object passed to `create_task`. Call `read_learnings(project_root)` first (once per task; skip if `jira-intake` or `github-issue-intake` already did): notes about how requests get phrased on this team (e.g. "'the dashboard' is ambiguous") affect `requirement_clarity`. Do not read the codebase yourself. First fill in all five flags from the task text and a `search_precedent` call if useful; `files_affected` and `has_precedent` are then guesses.

Measure them from the repo. Before `create_task`, call `dispatch_analysis_task` with `skill: "triage-analysis"`, `stage: "triage"`, `project_root`, a throwaway `task_id` of `triage-<8 random hex chars>` (the task does not exist yet) and the ticket title and description as `instructions`. Poll `get_dispatch_result` as for any analysis stage. Do not `record_stage_artifact` it. Pass its `dispatch_id` to `create_task` as `triage_dispatch_id`: the server reads the measured `files_affected` and `has_precedent` out of it, uses them in place of your guesses, keeps your guesses next to them and logs both (`triage-log.jsonl`, and the task's first transition). Skip the analysis for an `investigation` kind and for a repo outside git. If the dispatch fails, or the server rejects it as unreadable, create the task without `triage_dispatch_id`, keep your text estimate and say so to the human. Never edit the flags to match what you expect the analysis to say. `requirement-analysis` refines them later. When unsure about the other flags, pick the HEAVY value and say why in the task description.

| Flag | Rule |
|---|---|
| files_affected | Rough count of files/modules. A guess is fine. |
| reversible | false for migrations, schema changes, deletions, data rewrites, anything hard to revert after it ships. |
| breaking | true if it touches a public API, shared library or another consumer's contract. |
| has_precedent | true if a similar pattern plausibly exists in the repo. |
| requirement_clarity | `high` if explicit input/output/acceptance criteria are given (a Jira ticket or GitHub issue with filled acceptance criteria is high automatically). `low` for vague or one-line ad-hoc requests. |

Heavy = breaking OR not reversible OR clarity low, OR (only when measured from the repo) `files_affected` at or above `policy.triage.heavy_files_affected` (default 8), or no precedent and at or above `heavy_no_precedent_files` (default 4). The server applies this; you only supply honest flags. Text guesses never trigger the size rules, so a task created without the analysis routes on the first three conditions only.

Kind. Also pick one `kind` from the task text and start the task description with `Kind: <kind>.` (no schema field; the orchestrator reads it back from the description). The kind changes what each stage must contain, see "Task kinds" in the system prompt. When unsure, use `feature`.

| Kind | Pick it when |
|---|---|
| bug | something that should work does not, and a failure can be described or reproduced |
| refactor | structure changes, behaviour must not |
| investigation | the human wants an answer ("how does X work", "why is Y slow"), not a change |
| feature | everything else |
