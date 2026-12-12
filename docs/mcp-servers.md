# MCP servers

Four MCP servers are used. Two are built in this repo, two are reused. The installer (`node dist/cli/index.js install ...`) registers all four; see [clients/README.md](../clients/README.md) for manual registration.

## Built here

### `workflow-state` ([src/mcp/workflow/](../src/mcp/workflow/))

State, policy, artifacts and learnings. Storage is SQLite (`workflow.db`) plus `policy.json` and `learnings/`.

| Group | Tools |
|---|---|
| Tasks | `create_task`, `get_task_state`, `find_task` (by task id, Jira key, PR number, or `#123` for a GitHub issue), `list_pending_tasks`, `list_child_tasks`, `delete_task` |
| Stages and gates | `list_valid_transitions`, `transition_stage`, `approve_stage`, `check_gates`. A `pre_transition` [hook](hooks.md) can refuse `transition_stage` with the hook's name and output; `approve_stage` fires `stage_approved` hooks |
| Artifacts | `record_stage_artifact` (from a `dispatch_id`, no copying), `get_stage_artifact` |
| Open questions | `get_open_questions` (parsed list + ready-to-print reply with how to answer and Options), `answer_open_questions` (records answers as a new version, no model call), `check_requirement` (the requirement quality gate for the latest requirement: passed, waived or failed, with the problems), `waive_requirement_gate` (the human's say-so and reason, for that version only; never in an autonomous run). With option `test_levels` on: `check_test_levels` and `waive_test_levels_gate`, the same pair for the plan's Test Plan (every test labelled unit, api, e2e or none, with its criterion, every criterion covered); refused while the option is off. A task cannot leave the requirement stage while the document has no acceptance criteria, a criterion that cannot be tested as written, or an unanswered open question |
| Database structure | `report_db_schema` (structure only, refused with row data; parks a proposed page), `list_db_schemas` (pending proposals, saved pages and their age), `approve_db_schema` (only on the human's yes, never in an autonomous run), `dismiss_db_schema`. Refused while option `db_schema` is off. See [workflow.md](workflow.md#database-structure-option-db_schema) |
| Server-driven steps | `advance_task(task_id, wait_seconds?, dry_run?)`: the server looks at the task's stage, documents, gates and dispatch and performs exactly **one** action of the requirement -> design -> plan pipeline, then returns `action`, `outcome`, `detail`, the `artifact` it recorded, `warnings` and the `next` action. Actions: `dispatch` (starts the stage skill, with instructions built from the earlier documents and any gate findings; the task is marked in-flight), `wait_dispatch` (waits up to `wait_seconds`, max 55, then records the document with its `input_refs`, skill version and platform, or reports the failure), `transition` (only when `Gates.blockReason` allows it; a refusal comes back as outcome `blocked` with the reason), `await_human_answer`, `await_human_approval`, `needs_judgment` and `done` (nothing is done: show the questions, ask for the approval, decide, or stop). It never approves or waives a gate and never moves a task into `verification`. A dispatch that changed files although read-only is untrusted: nothing is recorded and it stops at `needs_judgment`. After `max_dispatch_retries + 1` attempts for one stage it stops at `needs_judgment`. A parked task, a task past `plan` and an investigation task are `needs_judgment`: those are still driven by the agent with the stage tools. Text it returns (questions, gate problems, errors) is redacted. `dry_run` only reports the action. Same logic as `sdlc-orchestrator advance` |
| Policy | `get_policy`, `update_policy` (validated; a bad patch is rejected) |
| Edge cases and search | `record_edge_case`, `search_precedent`, `list_zero_hit_searches` |
| Change log | `record_change`, `list_changes`, `fold_changes`: small change requests made after the documents were written; sessions follow the log on top of the documents, so nothing is regenerated |
| Review prompt | `get_review_signal` (is an `edge-case-review` due: problems since the last review vs `edge_case_review_after`), `mark_edge_cases_reviewed` |
| Dispatch bookkeeping | `set_dispatch_status`, `check_file_overlap` (also says whether the other story has the same `base_branch`), `update_linked_refs`, `set_task_base` |
| Bug fixes (task kind `bug`) | `create_task` with `kind: "bug"` (and `hotfix: true` for a production bug; needs `ci_gate` on). `record_bug_reproduction` (the test-authoring dispatch and the red `run_tests` dispatch, read from their records; the test is then frozen), `record_cannot_reproduce` (the human's reason; never in an autonomous run or for a hotfix), `record_root_cause` (kept on the task and parked as a learning candidate). `dispatch_coding_task` refuses a bug without a recorded reproduction, requires `target_files`, freezes the test and forces `scope_check` to `fail`. A bug cannot move from implementation to test without a reproduction; a hotfix cannot reach done without an approving AI review and a passed CI gate |
| CI gate (option `ci_gate`) | `handle_ci_result` (the PR's checks as the agent read them; the server decides pending, not passed, failed or passed, and returns `coding_instructions` on a failure within `ci_retry_limit`), `waive_ci_gate` (the human's say-so and reason; never in an autonomous run). Without a passed or waived result a task in review cannot move to done. Both are refused while `ci_gate` is off |
| PR feedback (option `pr_feedback`) | `report_pr_feedback` (review comments and Sonar issues the agent read; stored as proposals), `decide_pr_feedback` (the human's choice: fix, reply only, dismiss; refused in an autonomous run), `start_pr_feedback_fix` (approved items to a coding session, capped by `pr_feedback_retry_limit`), `list_pr_feedback`, `draft_pr_reply`, `approve_pr_reply`, `record_pr_reply_posted` (a reply is posted only after the human approves its exact text). A task in review cannot move to done while feedback is open. All refused while `pr_feedback` is off |
| Spec proven wrong | `report_spec_wrong` (sends a task back to plan / design / requirement with the issue as an open question) |
| Learnings | `read_learnings`, `write_learning`, `remove_learning` (see [learnings.md](learnings.md)) |
| Memory candidates | `record_memory_candidate` (park a suggestion: `add`, `remove` a duplicate or `migrate` up a layer, aimed at `repo_instruction`, `knowledge` or `learning`; repeats refused, an add the repo already says refused, near matches reported, 30 pending per repo), `list_memory_candidates`, `resolve_memory_candidate` (close it after the human decided; a migration into the repo needs the text to be there), `find_memory_overlaps` (likely duplicates across the layers, no model call). None of them applies anything. `get_review_signal` also returns `pending_candidates` |
| Unattended runs | `start_autonomous_run`, `stop_autonomous_run`, `list_runnable_tasks`, `autonomous_answer_open_questions`, `park_task`, `unpark_task`, `mark_ready_for_review`, `get_autonomous_run_report`; `approve_stage` also accepts an `autonomous:<run_id>` approver, which the server checks against `policy.autonomy` (see [autonomous-mode.md](autonomous-mode.md)) |

`list_pending_tasks` takes `project_root` (absolute path) or `repo` (a registered name from `list_projects`, matched without regard to case). If both are given, `project_root` wins. A name that is not registered, or matches more than one registered repo, is an error that says what to pass instead.

### `dispatch` ([src/mcp/dispatch/](../src/mcp/dispatch/))

Starts worker sessions on any configured AI platform and reports results. Dispatches are always asynchronous: a `dispatch_*` call returns a `dispatch_id` and `get_dispatch_result` is how the outcome comes back. How a session runs and what is checked afterwards: [architecture.md](architecture.md).

| Tool | Purpose |
|---|---|
| `dispatch_analysis_task` | Read-only session running a stage skill (requirement, design, plan, breakdown). Gets learnings and the repo's own instruction files injected |
| `read_project_source_files` | Reads only exact user-named relative paths (up to 12 files); no directory listing, globbing, recursive traversal or project scan. Secret-like files are denied, size-capped and redacted |
| `list_knowledge_documents` | Lists Markdown documents in one project's separate knowledge store; does not inspect the source repo |
| `read_knowledge_document` | Reads one Markdown document from the separate knowledge store; rejects traversal and symlinks |
| `write_knowledge_index` | Regenerates `_index.md`, a generated overview of every page with its summary, scope and freshness |
| `check_knowledge_freshness`, `check_knowledge_citations` | Local checks of a page against the code it cites; no model call |
| `write_knowledge_document` | Creates or explicitly overwrites one Markdown knowledge document outside the source repo; overwrite is off by default |
| `delete_knowledge_document` | Deletes one knowledge document; refuses unless `confirmed=true`, set only after the user approves that page |
| `dispatch_e2e_task` | Optional end-to-end step after the code is done: a read+write session writes e2e tests for the acceptance criteria and runs them. It can only write inside `e2e_paths`; the server then runs `e2e_command` itself and returns `e2e_passed`, `e2e_exit_code` and `e2e_output`. Refuses unless both settings exist |
| `dispatch_verify_task` | Optional browser verification after the tests pass: a read-only session opens `verify_url`, checks each acceptance criterion of the requirement and writes the verification document, with evidence files. Offer it only when `get_repo_settings` shows `verify.ready`. Refused without `verify_url`, on `main` or `master`, for a branch that does not exist, without requirement criteria, in autopilot, and on a platform that is not an MCP client (`platforms.<id>.mcp_client`). Any changed file or commit in the repo fails the dispatch. Returns a `dispatch_id`; poll `get_dispatch_result`. When it completes, store the document with `record_stage_artifact(stage="verification", dispatch_id=...)`. See [Verification session](#verification-session) |
| `dispatch_test_authoring_task` | Optional tests-first step: read+write session that writes only the failing tests; the files it wrote are frozen for the coding session |
| `dispatch_coding_task` | (every `dispatch_*_task` that starts a session first runs the repo's `pre_dispatch` [hooks](hooks.md) and is refused if one fails.) |
| `dispatch_coding_task` | Read+write session on the task branch (never `main`/`master`), in the repo checkout, starting a new branch from the task's `base_branch`. Refused for an unknown task, and for a task still before `implementation` in the policy's stage order (the stages are worked in order). Refused while another task's write session is running in the same repo. Gets learnings injected. Checks the plan's scope (`target_files`), frozen tests (`frozen_from_dispatch`) and reports `spec_wrong` |
| `dispatch_review_task` | Optional independent code review: read-only session on a different platform or model than the coder (`review_platform` in config.json), given the branch diff against `base_branch` (default `main`, else `master`) plus the requirement and plan as `context`. The call reports `independent` and why; the result's `artifact` is the review (verdict, findings, plan compliance, tests). Before any AI session starts, the repo's lint and typecheck commands, a dependency audit and a static analysis command run on the branch (`lint_command`, `typecheck_command`, `dependency_audit_command`, `static_analysis_command`; the first three are detected when not set, `none` turns one off; a tool that cannot run is skipped and says so); a failure returns `status: "precheck_failed"` with the output and starts no review. The reviewer gets the acceptance criteria as a checklist and the callers and tests of the changed exports. Advice only, not recorded as a stage document |
| `run_tests` | Runs the repo's test command. `expect_fail` adds a `verdict` (red / vacuous / broken) for tests written first |
| `get_repo_settings` | `ticket_source` (`jira` or `github`), `tests_first`, `scope_check`, `scope_allow`, test command and `e2e_ready` for a repo, `models` (the model each agent role, triage, analysis, coding, test and review, would use and where that comes from; null is the platform's own default), `model_groups` (roles that use a model group: its members in order), `roles_without_model` (roles that would run on the AI CLI's own default model), and `features`: each [lifecycle option](configuration.md#lifecycle-options) with `on`, `source` (repo, global or default) and `missing` settings. Also `verify`: `url`, `start_command` (redacted), `headed`, `handover_timeout_minutes` and `ready` (true when `verify_url` is set, so `dispatch_verify_task` can be offered).
| `get_dispatch_result` | Status and outcome of any dispatch. `wait_seconds` (max 55) holds the call until it finishes. While running it reports `elapsed_seconds`, `quiet_seconds` and `progress_tail` (the session's last printed output, when the CLI streams any). `redacted` lists secret-looking strings removed from the prompt (kind to count, never the values). `secrets_in_output` / `secrets_in_files` warn that a secret-looking string appeared in what the session printed or in a file it wrote (kind and count, never the value). `restrictions` says which secret-file, command and sandbox rules the platform enforced for the session and which it could not. For analysis and review sessions `repo_instructions` says how the repo's own instructions reached the session: `native` (its CLI loads them), `injected` (pasted into the prompt) or `none`. A verify session adds the statuses `waiting_for_developer` and `paused`, which both count as running, with `waiting_reason`, `waiting_since` and a `next` hint that names the `sdlc-orchestrator verify` command the developer runs. `model` and `model_source` say which model ran and where it came from (`CLI default` = none was set). When a role uses a [model group](configuration.md#model-groups-one-name-for-the-same-model-on-several-platforms) and a member hits a usage limit, the server starts the next member as a new dispatch and this call follows to it: the result is the newest dispatch (its `dispatch_id` may differ from the one passed) and `rotated_from` lists the members that hit a limit. `rate_limited` with `rotation_skipped` means the session had already changed files, so it was not rotated
| `cancel_dispatch` | Stops an in-flight dispatch (kills the CLI and its child processes) and records it as failed so the stage can be retried. Only after the human chooses it |
| `get_usage` | Token use (and cost where the CLI reports it) of finished dispatches, in total and by kind, platform and task. `task_id` narrows it to one story. Estimated numbers are a lower bound. With `task_id` and `project_root` it also shows the task against its budget. All `dispatch_*` tools take `override_budget` (only after the human agrees) to continue past a `block` budget |
| `list_projects` | Registered repos |
| `get_config` | All settings, global and per project (read-only; changes are made with the `sdlc-orchestrator` CLI) |
| `remove_worktree` | Delete a task's git worktree, and with `delete_branch` its branch; refuses uncommitted work unless forced |
| `list_platforms` | Configured AI platforms and routing |

### Verification session

`dispatch_verify_task` starts a worker that drives a browser. The worker gets two extra tools from the `dispatch` server. They exist only inside a verify session, because the server registers them only when the session passes its id and key in the environment. The chat agent's server never has them.

| Tool | Use |
|---|---|
| `verify_request_handover` | The worker asks the developer for a manual step (a login, an MFA code, a captcha) and gives a short reason. It waits up to 50 seconds and returns `done`, or `still_waiting` with a `handover` number. The worker calls it again with the same reason and that `handover` number, so it keeps waiting on the same handover even if the developer finished between the calls. Without the number, a call with the same reason as the last finished handover, less than 2 minutes after the developer finished it, is a re-poll and returns `done` for it; any other call opens a new handover. A different reason while a handover is open is refused |
| `verify_checkpoint` | The worker calls it before each batch of browser actions. It returns `go`, `still_paused` (the developer paused the session) or `stop` (the session ended) |

Statuses of a verify dispatch:

| Status | Meaning |
|---|---|
| `in-flight` | The worker is running |
| `waiting_for_developer` | A handover is open. The worker waits and the work clock stops. The developer runs `sdlc-orchestrator verify done <dispatch_id>` in a terminal |
| `paused` | The developer paused the session with `sdlc-orchestrator verify pause <dispatch_id>`. The worker stops at its next checkpoint |
| `completed`, `failed` | Final. A handover or pause left open longer than `verify_handover_timeout` ends the session as `failed` |

Only the developer can finish a handover, pause or resume, from an interactive terminal. Neither the chat agent nor the worker has a tool for it.

Storing the result: `record_stage_artifact` takes `stage="verification"` only with a `dispatch_id` of a completed verify dispatch and without `content`. The server checks that every criterion has exactly one verdict (`met`, `not met` or `not verifiable`), that `met` and `not met` cite evidence files inside the evidence folder, and that no handover is still open. It then rebuilds the Summary and Manual steps sections itself and stores the document. `approve_stage` refuses the `verification` stage: the developer approves it in the local UI ([workflow.md](workflow.md#verification-stage)).

## Reused, not built

| Server | Use |
|---|---|
| Atlassian (Jira) | Read Jira tickets |
| GitHub | Find the PR for a task branch, read review comments and CI results |

Installer flags: `--no-integrations` skips these two; `--jira-server` and `--github-server` set their server key names. Claude Code and Cursor need a GitHub token: `--github-token-env <VAR>` reads it from that variable, otherwise `gh auth token` is used, and it is sent as a bearer header (stored in plain text in the tool's own config in your home folder). With `--mode repo` for Claude, the repo `.mcp.json` gets `${VAR}` instead of the token, so nothing secret is written into the repo. Copilot CLI signs in on its own.

## Not MCP: worker platforms

Dispatched work runs through the Claude, Copilot or Cursor CLI, or a custom command declared in `config.json`. These are execution platforms, not MCP servers. How platforms are chosen and configured: [Configuration](configuration.md).
