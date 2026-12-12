# Features and AI practices

## What it can do

- **Three ways in:** a Jira key or GitHub issue (`ticket_source`), a plain description, or resume by task id, Jira key or PR number.
- **Triage by risk:** small reversible changes skip straight to coding; risky or vague ones get requirement, design and plan first.
- **Versioned documents:** fixed templates, each revision kept, stamped with the skill version and AI platform that wrote it. Open and edit them in any editor.
- **Approval gates** on risky plans, with an optional auto-approve timeout.
- **Big stories split for review**, one child task per part, with a progress table on the parent.
- **Branch per task**, never `main`, with a configurable name pattern.
- **Tests first (optional)** with the tests frozen, a **scope check** against the plan, and **wrong-spec handling** that sends a task back instead of patching around it.
- **Test, retry, review** with capped retries, then flagged for a human.
- **Any AI platform** (Copilot CLI, Claude Code, Cursor, or a custom command) for the chat and for the workers, chosen independently, with the model settable per platform or per repo.
- **Model groups:** one name for the same model on several platforms; a role set to a group moves to the next member when one hits a usage limit, and an analysis session (or a write session that changed nothing yet) is restarted there automatically ([configuration.md](configuration.md#model-groups-one-name-for-the-same-model-on-several-platforms)).
- **Read-only enforced twice** for analysis: by the platform CLI where possible and by a git check afterwards.
- **Memory:** durable team notes (learnings), the repo's own instruction files, and full-text search over past decisions.
- **Resilience:** double-dispatch guard, lost-process detection (also when the pid was reused), cancel, timeout, live elapsed time and last output, daily backups, automatic pruning of old session folders.
- **Workspaces and multi-repo:** read context from other repos; split changes that span repos into one task per repo.

## AI practices: covered and roadmap

Practices the community commonly expects when AI does software delivery, and where this project stands.

**Covered**

| Area | What you get |
|---|---|
| Context | Fresh one-shot worker sessions, a small orchestrator, hand-off through Markdown documents |
| Memory | Learnings, repo instruction files (capped; files the AI CLI reads itself are not repeated, agents and skills are indexed), full-text search over past decisions |
| Control | Approval gates, read-only analysis (enforced twice), a branch per task, never `main` |
| Checks done by code | Scope check, frozen tests, double-dispatch guard, tests with capped retries |
| Process | Triage by risk, requirement → design → plan, big-story split, wrong-spec return |
| Independent review | Optional read-only review of the branch diff on a different platform or model than the coder, with a verdict and findings, after a free lint and typecheck pass; checks each acceptance criterion off and gets the callers and tests of the changed code; `reviews stats` shows how often a human overrules its approvals. See [workflow.md](workflow.md) |
| Traceability | Versioned documents stamped with skill version and platform, task history, PR lookup |
| Operations | Model pinning, timeout, cancel, lost-process detection, daily backups, pruning |
| Portability | Copilot CLI, Claude Code, Cursor or a custom command, chosen separately for chat and workers |
| Memory candidates | While it works, the agent parks things worth remembering (a repo rule, a code fact, a team habit) as candidates, each aimed at one of three places: the repo's instruction files, a knowledge page, or a learning. It also spots duplicates (the repo's instruction files are the most shared copy, then knowledge pages, then learnings) and proposes removing the less shared copy, and proposes moving local content into the repo's instructions when you want to share it. At the end of a task it shows them and you save, edit or skip each one. Nothing is written or removed without your approval, and a skipped idea is not proposed again. See [learnings.md](learnings.md#memory-candidates-how-the-agent-proposes-what-to-remember) |
| Feedback loop | `edge-case-review` turns recurring problems into rules, repo-instruction suggestions or learnings. The server counts logged edge cases and tasks out of test retries since the last review; at `edge_case_review_after` (policy, default 5, 0 = off) the orchestrator offers the review as one option, never runs it unasked |
| Evals | `evals check` (free, offline) and `evals run` (live) test the five stage skills (four analysis skills and `code-review`) against fixed sample stories (8 cases), with `--repeat N` to measure flakiness. A free offline test also checks that the orchestrator prompt and skills only name tools that exist; see [Evals](cost-and-evals.md#evals-for-skills-and-prompts) |
| Data handling | Secret redaction on every prompt (on by default) and an untrusted-content warning in every dispatch; see [Data handling](security.md#data-handling-and-secrets) |
| PR feedback | Option `pr_feedback`: reviewer comments, Copilot review comments and Sonar issues are reported by the agent and stored as proposals; the human chooses fix, reply only or dismiss; approved items go to a capped fix round; replies are drafted, approved and then posted with a hash check; a Sonar security hotspot is human-only; NOSONAR is caught by the pre-review scan. See [workflow.md](workflow.md#pr-feedback-option-pr_feedback) |
| CI gate | Option `ci_gate`: the PR's required checks decide whether a task may leave review. The server maps check states (no checks and no required checks are never a pass), retries a failure once by default with its own limit, redacts CI output, and lets only a human waive it. See [workflow.md](workflow.md#7-ci-gate-option-ci_gate) |
| Database structure | Option `db_schema`: the agent reads tables, columns, keys and indexes through a database MCP server you run (read-only login) and reports them; the server refuses row data, redacts, and parks a knowledge page as a proposal that is saved only when you approve. See [workflow.md](workflow.md#database-structure-option-db_schema) |
| Process numbers | `tasks stats` and the dashboard Process tab: hours per stage, created-to-done time, first-pass rate of the AI review and CI, test retries. Read only. See [workflow.md](workflow.md#6-test-retry-and-review) |
| Lifecycle options | Opt-in switches (`confluence_pull`, `confluence_push`, `jira_write`, `ci_gate`, `test_levels`, `db_schema`), off everywhere by default, per repo with a global default, with their dependencies checked when set. `ci_gate`, `pr_feedback`, `test_levels` and `db_schema` are built; the others are the next steps of [lifecycle-workflow.md](lifecycle-workflow.md) and the GitHub issues. See [configuration.md](configuration.md#lifecycle-options) |
| Hooks | Your own commands at workflow events: `pre_transition` and `pre_dispatch` can refuse a step (fail closed), five more events observe. Set with the CLI, run by the server, so they work the same on Claude Code, Copilot and Cursor; see [hooks.md](hooks.md) |
| Restricted workers | Secret files and risky commands are denied to worker sessions through each CLI's own rules, plus an optional OS sandbox; each dispatch records what was and was not enforced; see [Restrictions](security.md#restricting-what-workers-can-touch) |
| Team sharing | `shared_dir` in `config.json` moves `policy.json` and `learnings/` into a folder the team keeps in git; tasks and documents stay private. Sync is plain git; see [learnings.md](learnings.md) |
| Nested role settings | `analysis`, `coding`, `review`, `triage` and `test` each take an optional `platform` and `model`, per repo or globally, so one repo can code on one tool and analyse on another. See [configuration.md](configuration.md#configuration) |
| Cost visibility | Every dispatch records token use; `dispatches usage` and the `get_usage` tool add it up per task, kind and platform; see [Cost](cost-and-evals.md#cost-per-dispatch). A per-task budget can warn or block further dispatches |
| GitHub issues as tickets | `ticket_source: github` per repo (or global): the agent reads issues with `gh issue view`, tasks carry `source: github` and `linked_refs.github_issue`, `find_task` takes `#123`, branches default to `story/issue-123`. See [configuration.md](configuration.md#where-tickets-live-ticket_source) |
| Project knowledge | The agent co-writes Markdown docs from your instructions and selected source files, and saves them in a local knowledge store that every worker session can read. No repo-wide scan. See [knowledge-pipeline.md](knowledge-pipeline.md) |
| Browser verification (issue #20, shipped on branch `story/issue-20`, issue still open) | Option `verify_url`: after the tests pass, a read-only AI session drives the running app in a browser, judges each acceptance criterion with screenshots as evidence and reports defects. A login or MFA code is a handover: the developer finishes it with `sdlc-orchestrator verify done`. The start command is stopped on every way a session ends. The verification stage has an always-on approval gate that only the developer can pass, in the UI. Never in autopilot. See [workflow.md](workflow.md#verification-stage) |

| Core boundary (issue #26, phase 0 of the AI Factory split) | `src/core/` holds the process, clock, Copilot trust and e2e helpers; the cross-imports between `workflow`, `dispatch` and `knowledge` are gone, and a test keeps them gone. No change in tools, CLI or stored data. See [ai-factory-migration-plan.md](ai-factory-migration-plan.md) |
| Execution record (issue #27, step 1.1) | A dispatch's `meta.json` is written as a generic `ExecutionRecord`; task id, kind, branch, skill version and the other workflow fields sit under `metadata`. Old files still load. No change in tools or CLI |
| Platform adapters in Core (issue #27, step 1.2) | `platforms.ts` and the restriction rules moved to `src/core/`. The request `mode` became `permission` (`read-only` or `read-write`); a small mapping in `dispatch/session-mode.ts` keeps the three session kinds. No change in tools, CLI output, stored data or statuses |
| Usage and rotation in Core (issue #27, step 1.3) | Token and cost totals, the estimate rule and model-group rotation moved to `src/core/`. A request can carry `maxCostUsd`: when the scope it runs in (for a dispatch, the task) has already used that much reported cost, the request is refused before a session starts; `override_budget` skips it. The per-task budget and `get_usage` output are unchanged |
| Execution events in Core (issue #27, step 1.4) | An in-process bus publishes `execution.queued`, `started`, `completed`, `failed` and `cancelled`. Dispatch hooks are now a subscriber of it: `pre_dispatch` still refuses a dispatch before any session starts, and `post_dispatch` fires at the same moment as before. No change in hook settings, tools or statuses |
| Runtime in Core (issue #27, step 1.5) | A worker session now runs through a `Runtime` interface (`core/runtime/`, with `LocalRuntime`). `runner.ts` was split: git helpers are in `dispatch/git.ts`, the checks after a session in `dispatch/pipeline.ts`. All dispatch statuses and results are unchanged. The test dispatch, the verify start command, hooks and autopilot still start their own processes (later steps) |
| Factory client (issue #27, step 1.6) | `FactoryClient` (`core/client.ts`) with `submit`, `get`, `cancel`, `list`, `workers`, `usage` and `subscribe`. The dispatch, review and eval starts, `get_dispatch_result` and `cancel_dispatch` go through it. A generic `submit` takes an idempotency key (the same key returns the first run), a time limit and a cost limit, and returns the caller's metadata as sent. Tool names and results are unchanged. Verify sessions still use the runner directly |
| Run a command in Core (issue #27, step 1.7) | `runCommand` in `core/execution/` runs a plain command through a `Runtime`, with a time limit and output tail. The test run (`run_tests`, including the `expect_fail` verdict) and the end-to-end command use it. Results are unchanged. A boundary test lists the four places that still start processes themselves: hooks, the verify start command and two in autopilot |
| SDLC code under `src/sdlc/` (issue #28, step 2.1) | `workflow/`, `knowledge/`, `autopilot/`, `evals/`, `dispatch/` and `stores/` moved under `src/sdlc/`, one folder per commit, with only import paths and three bundled-file paths changed. No change in tools, CLI, dashboard or stored data. The gates split from #6 is not part of this step |
| Config split (issue #28, step 2.2) | The Core keys of `config.json` (platforms, model groups, timeouts, restrictions, `require_model`) are typed and read by `src/core/config/`; the plugin reader adds the rest. One file for the user, old files load unchanged, no change in `get_config` or the CLI. See [configuration.md](configuration.md#one-file-two-readers) |

**Roadmap:** knowledge synthesis and freshness tracking remain in the GitHub issues.
