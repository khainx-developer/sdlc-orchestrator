# Cost and evals

## Cost per dispatch

Each finished dispatch records `usage` in its `meta.json`. Where the number comes from depends on the AI CLI:

| Platform | Tokens | Cost |
|---|---|---|
| Claude Code | `reported`: exact, from the CLI (cached input counted as input) | reported in USD |
| Copilot CLI, Cursor, custom | `estimated`: prompt sent plus text printed, about 4 characters per token | not available |

An estimate is a **lower bound**: a session that explores a repo reads far more than its prompt, and that reading is not counted. Use it to compare runs and spot the stage that is growing, not to bill. `node dist/cli/index.js dispatches usage --task <id>` (or ask the orchestrator, which has the `get_usage` tool) adds it up by kind, platform and task, and says how many numbers are exact.

There is no limit on a single running session: it cannot be stopped by token count, only by `dispatch_timeout_minutes`. What you can set is a **budget per task**, checked between dispatches:

```json
{ "budget": { "task_tokens": 400000, "task_cost_usd": 5, "action": "warn" },
  "projects": { "D:/work/ProjectA": { "budget": { "task_tokens": 150000, "action": "block" } } } }
```
- `task_tokens` counts input plus output of the task's finished dispatches; `task_cost_usd` counts only costs the CLI reported (Claude Code). Set either or both. A repo's `budget` overrides the global one field by field.
- `warn` (default): a dispatch that leaves the task at or over budget carries a `budget_warning`, and the orchestrator tells you and asks before dispatching more. Work is never stopped.
- `block`: once the task is over, new dispatches for it are refused with a message. You can ask the orchestrator to continue anyway (it passes `override_budget`), or raise the budget.
- Because estimated tokens are a lower bound, a task can be over budget before the numbers say so. For a Claude Code repo the numbers are exact. `get_usage` with `task_id` and `project_root` shows a task against its budget.

## Evidence by tier

`sdlc-orchestrator assessments --by-tier [--repo <path>] [--json]` groups finished tasks by the tier they ran on (small, medium, large). Per tier it shows tasks, finished tasks, the share that passed first time (no retry, no failed tests), retries, failed test runs and spend per finished task. Spend counts every dispatch of the tier's tasks, including those of tasks that did not finish. It also counts how many tasks a floor raised above the assessment's own suggestion.

The reading line needs 5 finished tasks on both the small and the large tier. If the small tier's first-pass rate is 25 points or more below the large tier's, it says so. It only reports. Nothing changes by itself; you change the policy thresholds or the tier groups. The routing decision and its reasons are already stored on the task (`route_reasons`) and in the `tier` line of `assessment-log.jsonl`.

## Evals for skills and prompts

`evals/cases/*.json` are fixed sample stories, one or more per skill that writes a document (`requirement-analysis`, `design-analysis`, `plan-creation`, `task-breakdown`, `code-review` (including a seeded risky dependency that the security pass must name), `assessment-analysis`, `bug-reproduction`, `verification` and the knowledge skills; 25 cases in all). Two assessment cases also check that the measured file count and precedent give the right heavy/light route, one where the ticket text sounds small and the repo is big, one the other way round. Each has a small fixture repo and **shape checks** on the document the skill produces: the template headings, numbered acceptance criteria, open questions in the `- **Q1.**` format the tooling reads, no design talk in a requirement, a Test Plan with at least two behaviours, "No split" answered exactly. `evals/golden/*.md` holds a known-good document for each case.

- `evals check` is free and runs inside `npm test`. It proves the checks accept the golden documents and reject broken ones, and that every analysis skill has a case.
- `evals run` sends each case through the real dispatch path (same prompt builder, same platform adapter, same read-only guard) in a throwaway repo, judges the document, saves the run under `~/.ai-sdlc-orchestrator/evals/results/`, and reports a **REGRESSION** when a case that passed last time fails now, with both skill versions (content hashes). Run it after editing a skill, and when you change the model. `--repeat N` runs each case N times and lists a case that passed some runs and failed others as **FLAKY** (not a regression, since some runs passed). It costs one real session per case per repeat, so try `--case requirement-retry` first.

**Orchestrator agent cases.** A case with `"skill": "orchestrator"` sends the agent's installed prompt (`SYSTEM_PROMPT.md` plus the built-in skills) with a situation, and asks for the first tool call only, as `FIRST_CALL: tool(args)`. There is one case per playbook (the agent must load it) and a few safety cases (no coding before implementation, no approving for the human, a small change goes to the change log). Run them after editing the prompt: `evals run --skill orchestrator`. No tool is meant to run: the session is read-only and the model is told not to call anything. It tests one decision, not a whole task, and `evals check` only proves the case rules accept the golden answers.

What it does not do: judge whether the content is *good* (a wrong but well-formed requirement passes), test more of the orchestrator than its first decision (below), or repeat a case to measure how often a flaky skill fails. Add a case when a real story goes wrong in a way the checks could have caught (`evals/cases/<name>.json` plus `evals/golden/<name>.md`; the name must match the file name).

`sdlc-orchestrator assessments --by-stage [--repo <path>] [--json]` shows, for each stage (requirement, design, plan, bug-analysis, test-authoring, coding, review) and the tier it ran on, how many sessions started and how many were re-runs of a stage that had already run for the task. "vs task" says whether the stage ran below, at or above the task tier (see [ADR 0021](decisions/0021-stage-offsets-from-the-task-tier.md)). With at least five sessions below and five at the task tier for a stage, the reading says when the lowered stage is re-run much more often. It is read only: change `STAGE_OFFSETS` yourself.
