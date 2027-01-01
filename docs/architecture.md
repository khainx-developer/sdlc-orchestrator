# Architecture

How the pieces fit together, and why. For the story's journey through the pipeline see [workflow.md](workflow.md); for every tool see [mcp-servers.md](mcp-servers.md).

## The idea in one paragraph

A long chat with an AI that both manages a project and does the deep work fills its context and loses the thread. So the work is split in two. A small **orchestrator agent** (the chat you talk to) only decides *what happens next* and keeps a record. Everything heavy, such as reading the repo to write a design or editing code, is **dispatched** to a separate, short-lived AI CLI session. The orchestrator's rules and memory live in a **server with a database**, not in the model's head, so they survive restarts and cannot be forgotten or talked around.

## Overview

```mermaid
flowchart LR
    You([You]) -- chat --> Orch["Orchestrator agent<br/>(Copilot CLI / Claude Code / Cursor)<br/>system prompt + playbooks"]

    Orch -- MCP --> WF["workflow-state server<br/>tasks, stages, gates,<br/>artifacts, learnings"]
    Orch -- MCP --> DP["dispatch server<br/>starts and watches<br/>worker sessions"]
    Orch -- MCP --> EXT["Jira + GitHub servers<br/>(reused, optional)"]

    WF --> DB[("~/.ai-sdlc-orchestrator<br/>workflow.db, policy.json,<br/>artifacts/, learnings/")]
    DP --> DD[("dispatches/&lt;id&gt;/<br/>prompt, output, meta.json")]

    DP -- spawns --> W1["Worker session<br/>read-only analysis"]
    DP -- spawns --> W2["Worker session<br/>coding on a branch"]
    DP -- runs --> T["Your test command"]
    W1 & W2 --> Repo[("Your git repo")]
```

| Part | Role | Where |
|---|---|---|
| **Orchestrator agent** | The chat you talk to. Triages, picks the next step, asks you for decisions. Never edits files and never does deep analysis. | [orchestrator-agent/SYSTEM_PROMPT.md](../orchestrator-agent/SYSTEM_PROMPT.md), [skills/](../orchestrator-agent/skills/) |
| **`workflow-state` server** | The single source of truth: tasks, stages, approvals, stage documents, learnings. Enforces the rules (a gate cannot be skipped). | rules in [src/plugins/sdlc/workflow/](../src/plugins/sdlc/workflow/), tools in [src/mcp/workflow/](../src/mcp/workflow/) |
| **`dispatch` server** | Starts the worker AI CLI, watches it, checks what it did, returns the result. | engine in [src/plugins/sdlc/dispatch/](../src/plugins/sdlc/dispatch/), tools in [src/mcp/dispatch/](../src/mcp/dispatch/) |
| **Autopilot** | Optional runner for unattended work: gives the orchestrator agent one turn per task, one task at a time, within the rules of [autonomous mode](autonomous-mode.md). | [src/plugins/sdlc/autopilot/](../src/plugins/sdlc/autopilot/) |
| **Worker sessions** | Separate AI CLI processes (Copilot, Claude, Cursor, Codex or custom), one per stage. They do the reading, the writing and the coding. | the CLI you installed |
| **Jira and GitHub servers** | Existing MCP servers, reused: read tickets, find PRs. Optional. | not built here |

The chat tool you host the orchestrator in and the AI that does the dispatched work are **independent choices**: you can talk to it in Copilot CLI while analysis runs on Claude and coding on Cursor.

## Code layers

The source has three product layers, each a folder under [src/](../src/), and the interfaces beside them. A module imports only from its own layer or one below it.

| Product layer | Folder | What it is |
|---|---|---|
| 1. Plugins | [plugins/](../src/plugins/) | `plugins/sdlc/` is the SDLC plugin. A second plugin would be a sibling folder. A plugin reaches the factory only through `ai-factory-core/client.ts` and its types (`boundary.test.ts` pins no direct imports). A plugin gets a client from `createFactoryClient()`; the SDLC plugin registers its own at startup through `src/bootstrap.ts`. |
| 2. AI Factory Core | [ai-factory-core/](../src/ai-factory-core/) | Runs workers for any plugin: the client, execution records, events, usage and cost limits, model groups, the Core part of the config. It imports only the adapter layer, `shared/` and itself. |
| 3. AI runtime adapter | [ai-runtime-adapter/](../src/ai-runtime-adapter/) | How a worker is started and protected: platform adapters (one per AI CLI), the `Runtime` interface, `LocalRuntime` and `ContainerRuntime` (Docker), process helpers, the Copilot trust file and the restriction rules. It imports only `shared/` and itself. |

The finer layering below is the SDLC plugin's own structure plus the interfaces. In it, "Core" means layers 2 and 3.

```
  Interfaces     mcp/workflow   mcp/dispatch   cli           the only code that talks to the outside
                      |              |           |           (stdio MCP, argv); no rules live here
  ---------------------------------------------------------
  Domains        workflow    dispatch    knowledge    engine       autopilot    evals
                 stages,     sessions,   pages,       next step    unattended   skill
                 gates,      guards,     freshness,   of a task    runs         cases
                 autonomy    prompts     claims
  ---------------------------------------------------------
  Stores and     stores/ dispatch records, usage, budget, learnings, playbooks
  settings       config/ config.json, edits to it, restrictions, secret redaction
  ---------------------------------------------------------
  Shared         shared/ paths, JSONC (no knowledge of the project)
```

| Layer | Folder | What belongs there |
|---|---|---|
| Interfaces | [mcp/workflow/](../src/mcp/workflow/), [mcp/dispatch/](../src/mcp/dispatch/) | Tool names, argument schemas and descriptions, each file one group (`task-tools`, `document-tools`, `gate-tools`, `memory-tools`, `autonomy-tools`, `engine-tools`; `session-tools`, `knowledge-tools`, `config-tools`). A tool body is one call into a domain. `server.ts` only wires the groups and connects the transport. |
| | [cli/](../src/cli/) | `index.ts` routes `argv`; each command group is a file in `commands/`. |
| | [ui/](../src/ui/) | The local dashboard: a read-only `node:http` server and one page, both calling `Workflow` methods. See [dashboard.md](dashboard.md). |
| Domains | [workflow/](../src/plugins/sdlc/workflow/) | The workflow rules: `service.ts` (the `Workflow` facade: transitions, change log, and one-line calls into the parts below), `tasks.ts` (task records), `routing.ts` (route choice and the rewritten request), `gates.ts` (stage gates, requirement and test-level gates), `approvals.ts`, `cycles.ts` (review and CI cycles), `artifacts.ts` (documents and open questions), `views.ts` (read-only views and search), `open.ts` (database setup and migrations), `policy.ts`, `schema.ts`, `questions.ts`, `autonomy.ts` (unattended-run rules). The server is authoritative: a rule is enforced here, not in the prompt. |
| | [dispatch/](../src/plugins/sdlc/dispatch/) | The execution engine: `factory-client.ts` (the `FactoryClient` implementation), `session-mode.ts` (session kind to permission), `git.ts` (branches and changed files), `pipeline.ts` (the checks after a session: read-only, scope, frozen tests, branch, e2e), `runner.ts` (start, timer, save, cancel; runs the worker through a `Runtime`), `verify.ts` (what to record about a finished session, by kind), `guards.ts` (checks after a session), `prompt.ts`, `context.ts` (platform choice and the learnings, knowledge and repo instructions every prompt carries), `checkout.ts` (branches and worktrees), `review.ts` and `review-session.ts` (review helpers and starting a review). |
| | [knowledge/](../src/plugins/sdlc/knowledge/) | Project knowledge pages and their checks. |
| | [engine/](../src/plugins/sdlc/engine/) | The server-driven workflow (issue #70): `next-action.ts` (the pure `nextAction(state, policy, artifacts)` and the stage-to-skill table), `instructions.ts` (the dispatch instructions for requirement, design and plan, built from earlier documents), `ports.ts` (the narrow interfaces to the workflow and the dispatch domain), `engine.ts` (`Engine.step`: observe, decide, perform one action: an analysis or coding dispatch, a test run, a transition) and `drive.ts` (`driveTask`: the unattended-run steps that are pure code, used by the autopilot loop) and `wire.ts` (the only file that imports `workflow/` and `dispatch/`). Every move still goes through `Workflow.transition` and `Gates.blockReason`. |
| | [install/](../src/plugins/sdlc/install/) | `install.ts` (`runInstall`: write the orchestrator agent and MCP config for Copilot CLI, Claude Code and Cursor, then seed the config through `config-edit`), `agent.ts` (the agent prompt and front matter per tool), `mcp-config.ts` (merge servers into a tool's MCP file), `claude-user.ts` (register servers with the `claude` command). It never prints or exits: it logs through, and runs commands through, what the CLI hands it, and throws `InstallError`. |
| | [autopilot/](../src/plugins/sdlc/autopilot/) | `loop.ts` (the unattended-run loop), `agent.ts` (start the orchestrator agent for one turn), `report.ts`. |
| AI Factory Core | [ai-factory-core/](../src/ai-factory-core/) | The end-to-end command runner, the execution record, usage totals and the per-request cost limit (`usage/`), model-group rotation (`groups/`), the in-process event bus (`events/`), `execution/execute.ts` (runs one process through a runtime and captures its output) and `execution/run-command.ts` (runs a plain shell command with an optional time limit; the test run and the end-to-end command use it). `client.ts` defines `FactoryClient` (`submit`, `get`, `cancel`, `list`, `workers`, `usage`, `subscribe`), the one door a plugin uses; `dispatch/factory-client.ts` is its implementation, and the `dispatch_*` and `get_dispatch_result` tools call it. A request carries a `permission` (`read-only` or `read-write`), never a workflow word; `dispatch/session-mode.ts` maps a session kind to it. It imports only the adapter layer, `shared/` and itself. |
| AI runtime adapter | [ai-runtime-adapter/](../src/ai-runtime-adapter/) | The platform adapters (`platforms/platforms.ts`, one per AI CLI), the Copilot trust file, the restriction rules (`restrictions/`), process handling (`runtime/process.ts`: find and kill a CLI process), the work clock, and the `Runtime` interface with `LocalRuntime` and `ContainerRuntime` (`runtime/`), the only code that starts a worker process. The container runtime is off unless you set `platforms.<id>.runtime` ([configuration.md](configuration.md)). It imports only `shared/` and itself. |
| Stores and settings | [stores/](../src/plugins/sdlc/stores/), [config/](../src/config/) | Reading and writing files the other layers share. No workflow rules. |
| Shared | [shared/](../src/shared/) | Helpers with no domain knowledge. |

The domains and the SDLC stores are the SDLC plugin, and they live under [src/plugins/sdlc/](../src/plugins/sdlc/): `workflow/`, `dispatch/`, `knowledge/`, `engine/`, `autopilot/`, `install/`, `evals/` and `stores/`. `ai-factory-core/`, `ai-runtime-adapter/`, `config/`, `shared/` and the interfaces (`mcp/`, `cli/`, `ui/`) stay beside it. In the diagram and the table, a folder name without a prefix means the folder of that name under `src/plugins/sdlc/`.

`workflow/`, `dispatch/` and `knowledge/` do not import each other. Code two of them need lives in `stores/`, `shared/` or `ai-factory-core/`. The one exception in spirit is `engine/`, which sits above them and composes both; see the decision below. `src/test/boundary.test.ts` fails on a new cross-import (and on a domain or store importing `engine/`, or an `engine/` file other than `wire.ts` importing `workflow/`, `dispatch/` or `knowledge/`), on a Core import outside the adapter layer, `shared/` and itself, on the words analysis, coding, verify, task, stage or branch in `ai-factory-core/`, and on a `src/plugins/sdlc/` import of anything in `ai-factory-core/` other than `client.ts` or a type. No such import is pinned any more.

Where a change goes: a new tool is a file in `mcp/` plus a method in a domain; a new rule is in a domain and is then reachable from the tool, the CLI and the tests alike; a new AI platform is one entry in `ai-runtime-adapter/platforms/platforms.ts` (and its id in `config/builtin-platforms.ts`).

Hooks ([hooks.md](hooks.md)) live in the stores layer (`src/plugins/sdlc/stores/hooks.ts`). The workflow service calls them around a transition and an approval. For a session, the dispatch runner publishes `execution.queued`, `started`, `completed`, `failed` and `cancelled` on the event bus in `ai-factory-core/events/`, and `dispatch/hook-subscriber.ts` turns `queued` into the `pre_dispatch` check (an error from a `queued` handler refuses the dispatch) and `completed` and `failed` into `post_dispatch`. Their settings are read from `src/config` and edited by `src/config/config-edit.ts`, which the `hooks` CLI command uses.

## Model tiers

A model group named `small`, `medium` or `large` is a tier, and the groups are by task complexity, not by kind of work. The engine always chooses the tier for each worker session with the pure function `chooseTier` in `src/shared/tier.ts`. Input: the task's assessment (`assessment-log.jsonl`), its `breaking` and `reversible` flags, the rewrite decision, whether a test failed or a review asked for changes on an earlier try and the route's own tier. Output: `{ tier, reasons }`. The floors always give `large` and are rules in code, with tests: `breaking`, not reversible, an assessment that is missing, unfinished, unparsed or failed, a rewrite that is not approved, an earlier test failure, and an earlier review that asked for changes. Otherwise the tier comes from the rated difficulty and risk, and the model's suggestion can only raise it. The model never names the tier. The session code reads the tier through `memberPlan`, which uses the group of that name (the nearest defined one when it is missing), then the repo model and the default platform; there are no per-role model settings (ADR 0017); the assessment always runs on `small`. The review and verify sessions read the task's last recorded tier the same way ([0016](decisions/0016-review-and-verify-follow-the-task-tier.md)). The engine then moves the tier by a fixed offset for the session's role with `stageTier` (requirement one below; design, plan, bug analysis and review one above; test writing and coding as the task), and a floored task stays `large` for every role; a session started by hand gets the same offset, and a read-only scan with no task tier runs on `small` or `medium` instead of `large` ([0021](decisions/0021-stage-offsets-from-the-task-tier.md)). Decision: [0014](decisions/0014-model-tiers-chosen-by-evidence.md).

## Routes

A task is on one named route: `full`, `light`, `direct` or `answer`, defined in `policy.json` under `routes` (stages, tier, dispatch kind) and validated by the policy schema. The pure function `chooseRoute` in `src/plugins/sdlc/workflow/router.ts` returns `{ route, tier, reasons }` from the assessment, the triage flags and the policy; the floors of [0014](decisions/0014-model-tiers-chosen-by-evidence.md) force `full` on the large tier. `Workflow.routeTask` applies it once, before any session exists. The engine reads the route's stages through `WorkflowPort.pipeline(task_id)`, and `Gates.blockReason` refuses a stage the route does not list, so a route skips stages but never a gate. Decision: [0015](decisions/0015-assess-then-route-each-request.md).

## Why two servers, and why a database

- **Rules live in code, not in the prompt.** The server refuses an illegal move (for example leaving a gated plan without approval) and says why. The model cannot "decide" its way around it, and a new chat session cannot forget it.
- **Resume anywhere.** Everything about a story is in `workflow.db` and `artifacts/`. A new chat, another tool or another day can pick up with `resume <task>`.
- **Small context.** The orchestrator passes document *ids*, not text. A finished analysis session's document is copied into the task by the server (`record_stage_artifact` with a `dispatch_id`), never pasted through the chat.
- **Tool-neutral.** Nothing in the servers knows which chat tool or worker AI is used; that is configuration.

## Data model

SQLite (`workflow.db`) holds:

| Table | Contents |
|---|---|
| `tasks` | One row per task: repo, title, current stage, triage flags, branch, parent task, in-flight dispatch, `needs_attention` |
| `transitions` | Every stage change with its reason and the policy version (an audit trail) |
| `stage_artifacts` | Metadata for each stage document version (which skill version and platform made it, what it was built from). The document itself is a Markdown file under `artifacts/<task_id>/<stage>.v<N>.md`, so you can read and edit it |
| `approvals` | Who approved which stage and when. A newer version of the document voids an older approval |
| `edge_cases` | Judgement calls made outside the policy, and why |
| `search_fts` | Full-text index over past documents and edge cases, used to find precedent |

Other state on disk, all under `~/.ai-sdlc-orchestrator/` (override with `SDLC_DATA_DIR`):

| Path | Contents |
|---|---|
| `policy.json` | Stages, allowed transitions, approval gates, retry limits. Validated on every edit |
| `config.json` | Which AI platform and model do the work, per-repo overrides, registered repos, timeouts, retention |
| `learnings/` | Durable notes about the team's habits and ticketing quirks, injected into every dispatch |
| `decisions/` | Binding rules per project, injected into every session and checked against every requirement, design and plan |
| `dispatches/<id>/` | One folder per worker session: the prompt, raw output, `meta.json` (status, timings, results). New records use the `ExecutionRecord` shape from `src/ai-factory-core/execution/record.ts` with the workflow's own fields under `metadata`; old records still load. Old ones are pruned automatically |
| `backups/` | Daily copy of the database, learnings and artifacts (newest 14 kept) |

## Anatomy of a dispatch

This is the part that does the real work.

```mermaid
sequenceDiagram
    participant O as Orchestrator
    participant D as dispatch server
    participant W as Worker AI CLI
    participant R as Your repo
    participant S as workflow-state

    O->>D: dispatch_analysis_task(skill, instructions)
    D->>D: build prompt = skill + learnings + repo instruction files (not the ones the platform's CLI loads itself; agents and skills as an index, capped at repo_instructions_max_chars, default 12000) + instructions
    D->>W: start CLI with the prompt (stdin, argument or file)
    D-->>O: dispatch_id (returns immediately)
    W->>R: reads files (read-only)
    loop until finished
        O->>D: get_dispatch_result(wait_seconds)
        D-->>O: in-flight: elapsed, quiet time, last output
    end
    W-->>D: output, exit code
    D->>R: check git status: did it touch files?
    D-->>O: completed + artifact (or failed + reason)
    O->>S: record_stage_artifact(dispatch_id)
    S->>S: copy document, stamp skill version + platform
    O->>S: transition_stage
```

Key points:

- **Always asynchronous.** `dispatch_*` returns a `dispatch_id` straight away; results come only from `get_dispatch_result`. `wait_seconds` (max 55) lets the orchestrator wait without busy-polling.
- **The prompt is built by the server**, not the model: the stage skill (embedded, so every platform runs the same text and gets a content-hash `skill_version`), the repo's own instruction files (`CLAUDE.md`, `.github/agents`, `.cursor/rules`, `AGENTS.md`), and learnings. Prompts over 8,000 characters are handed over as a file to stay under Windows' command-line limit.
- **Kinds of session:** `analysis` and the independent `review` (read-only), `coding`, `test-authoring` and `e2e` (read and write, on the task branch), and `verify` (read-only, drives a browser). The `test` step is not a session: it is your test command run in a shell.
- **Platform adapters** ([platforms.ts](../src/ai-runtime-adapter/platforms/platforms.ts)) hide each CLI's flags, how read-only is enforced, and how its output is parsed. A custom CLI can be declared in `config.json` with placeholders.

### What the server checks after a session

These are enforced by the dispatch server, not requested from the AI:

| Check | Applies to | Effect |
|---|---|---|
| **Read-only** | analysis | If `git status` shows new changes in the repo (or any child repo of a workspace), the dispatch fails with `read_only_violation` and its artifact is not trusted |
| **Scope** | coding | The plan's "Files touched" is the allowed scope. Changes outside it are reported (`warn`, default) or fail the dispatch (`fail`) |
| **Frozen tests** | coding | When tests were written first, editing them fails the dispatch; originals are saved aside |
| **Branch** | coding | Work always runs on its own branch, never `main`/`master` |
| **Spec wrong** | coding | The session can report that the plan itself cannot work; the task goes back to an earlier stage instead of being patched around |
| **Timeout** | all | A session past `dispatch_timeout_minutes` is killed (with its child processes) and marked failed |

### Staying healthy

- **Visible while running:** `elapsed_seconds`, `quiet_seconds` and the last printed output (`progress_tail`) are reported, so slow can be told from stuck.
- **Cancellable:** `cancel_dispatch` kills the CLI and everything it started, and records why.
- **Lost process detection:** if the server restarts mid-run, the dispatch is marked failed ("process lost") instead of staying in-flight forever. Each dispatch records which process started it. While that process is alive, other servers, chats and CLI commands leave the record alone, even after the worker has exited, because the owner may still be running its checks. Each dispatch also records when its process started, because the operating system reuses a pid after a process ends. A pid whose process started at a different time is treated as lost too, and `cancel_dispatch` never kills it. Where the start time cannot be read, a live pid is trusted as before.
- **Queue per worker:** with `max_concurrent` set, a full platform queues new requests in order (`ai-factory-core/execution/scheduler.ts`). A queued dispatch has no process and no prepared checkout; it can be cancelled, can time out of the queue, and is marked failed if the server restarts.
- **Double-dispatch guard:** a task with a dispatch in flight cannot start another.
- **Housekeeping:** finished dispatch folders older than `dispatch_retention_days` (default 14) are pruned.

## Policy: rules as data

[`policy.json`](../config/policy.default.json) defines the stage list, which moves are legal, which stages need human approval (and whether only for risky tasks), and retry limits. Edits are validated before they are saved, so a typo fails immediately. Every transition records the policy version it was judged under.

## Multi-repo and workspaces

- **Read other repos:** a task can name `related_repos`; sessions may read them, never write.
- **Split work:** a big or multi-repo story is broken into child tasks, one per independently shippable part and per write target. The parent is the overview; each child has its own branch, tests and PR.
- **Workspace root that is not a git repo:** list its git children as `child_repos`. Analysis runs at the root; implementation runs per child repo.

## Memory

Three kinds, kept separate on purpose (details in [learnings.md](learnings.md)):

- **Decisions:** binding rules about how work on the *project* is done. Injected into every session; the server refuses a requirement, design or plan that does not account for each one.
- **Learnings:** short notes about the *team* (how requests are phrased, ticketing quirks). Read in full, injected into every dispatch.
- **Precedent search:** full-text search over past stage documents and edge cases, so a new request can find "we decided this before".

Facts about the *codebase* are not stored here. They belong in the repo's own instruction files, and the orchestrator surfaces them to you as suggestions to commit.

## Decisions and when to revisit them

Each decision has a record in [decisions/](decisions/README.md) that says why it was made. The table names the record and the observable sign that should reopen the decision.

**Non-goals**

- Not tied to one AI vendor: nothing platform-specific exists outside the adapter layer; the state server, policy, skills and documents are platform-neutral.
- No new chat UI: reuse any MCP-capable client you already have.
- Does not replace a repo's own `.github/agents` or `.github/skills`; those stay as they are and are read as context.
- Jira is not the source of truth for stage. Jira status sync is one-way and best-effort (and off by default); `workflow-state` is authoritative.
- The orchestrator does not read the codebase to do requirement, design or plan reasoning. That is dispatched, so its context stays small whatever the task size.
- It does not try to enumerate every edge case up front. It starts lean, logs judgement calls as edge cases, and grows rules from what actually recurs.

**Decided**

| Decision | Record | Revisit when |
|---|---|---|
| State in SQLite via Node's built-in `node:sqlite` (Node 22.5+) | [0001](decisions/0001-sqlite-state.md) | Several people need one shared orchestrator |
| Stage documents are Markdown files, metadata in SQLite | [0002](decisions/0002-markdown-stage-documents.md) | Never expected |
| Multi-platform through an adapter layer, with skills injected into the prompt | [0003](decisions/0003-adapter-layer-multi-platform.md) | A platform cannot be driven headlessly |
| Search is SQLite FTS5 over past documents and edge cases, not embeddings | [0004](decisions/0004-fts5-precedent-search.md) | `list_zero_hit_searches` shows keyword search often misses similar cases with different wording |
| No code index or codemap | [0005](decisions/0005-no-code-index.md) | Analysis sessions spend most of their time locating code (check `duration_ms` in a dispatch's `meta.json`) |
| Learnings are plain per-repo Markdown, read whole, never written from dispatch output | [0006](decisions/0006-plain-markdown-learnings.md) | Several teammates share one setup (learnings are per machine, not team-visible) |
| Secret-looking strings are redacted from every prompt, and every prompt labels ticket, repo and note text as untrusted data | [0007](decisions/0007-secret-redaction-and-untrusted-data.md) | A secret slips past the patterns, or a false positive hides text a stage needs (see [Data handling](security.md#data-handling-and-secrets)) |
| The optional AI review is a read-only dispatch, and it only advises | [0008](decisions/0008-read-only-ai-review.md) | Reviews rubber-stamp (approve every time), or the reviewer is the same platform and model as the coder. Measured by `sdlc-orchestrator reviews stats` |
| Codebase facts are suggested to you, not stored | [0009](decisions/0009-codebase-facts-suggested-not-stored.md) | Never expected |
| Dispatches are always asynchronous, polled | [0010](decisions/0010-async-polled-dispatch.md) | Never expected |
| Big stories are split automatically for review (breakdown), and the server refuses children until you approve it | [0011](decisions/0011-automatic-breakdown-with-approval.md) | Review shows the splits are usually accepted unchanged |
| Multi-repo: read-only context from other repos, child tasks for changes in several | [0012](decisions/0012-multi-repo-read-only-context.md) | Cross-repo changes become the norm |
| The next step of a task is chosen by code (`src/plugins/sdlc/engine`), not by the chat agent | [0013](decisions/0013-engine-picks-next-step.md) | A second plugin needs the same step-picking, or `wire.ts` grows past one file of glue |
| Model tiers (small, medium and large groups): a small model assesses each task, code picks the tier, hard floors always go to the large tier | [0014](decisions/0014-model-tiers-chosen-by-evidence.md) | The step-1 log shows the assessment often disagrees with the outcome, or it costs more than it saves |
| Models come only from the small, medium and large groups; no per-role model settings | [0017](decisions/0017-models-only-from-tier-groups.md) | A team needs a fixed model for one kind of work and a call-level override is too clumsy |
| A review that asked for changes is a tier floor | [0018](decisions/0018-review-changes-requested-is-a-tier-floor.md) | Reviews on `large` often ask for changes again, or findings can be graded by severity |
| A deploy is recorded and gated, not run | [0019](decisions/0019-deploy-is-recorded-and-gated-not-run.md) | A repo needs a CI system other than GitHub Actions, or an earlier environment should need approval |
| A lease is a long execution, and Core is served over loopback HTTP | [0020](decisions/0020-lease-is-a-long-execution-and-core-is-served-over-loopback.md) | Verify moves onto the lease, a second plugin needs a tool server, or Core runs on another machine |
| A stage runs a fixed offset from the task tier (requirement below; design, plan, bug analysis and review above); floors stay `large` | [0021](decisions/0021-stage-offsets-from-the-task-tier.md) | A lower requirement tier fails its gate more often, or the offsets must differ by repo |
| Ask only on a risky requirement or plan; take suggested answers on other tasks | [0023](decisions/0023-ask-only-on-risky-requirements-and-plans.md) | A taken suggestion is often wrong, or the keyword list lets a risky task through |
| The human approves the requirement and the design by default; auto-approval is an explicit override | [0024](decisions/0024-approve-requirement-and-design-by-default.md) | Approving two documents on small tasks costs more than the mistakes it catches |
| The user can give a project's workers their own MCP servers | [0025](decisions/0025-project-mcp-servers-reach-workers.md) | A server's write tools cause harm from a read-only session |
| Project decisions are checked by the server on every requirement, design and plan, and proposed from corrections | [0026](decisions/0026-decisions-are-gated-and-learned-from-corrections.md) | Documents claim to follow a decision that the code then breaks |
| The assessment measures the size of a task; there is no separate triage session | [0027](decisions/0027-the-assessment-measures-the-size.md) | The measured size is often far from the files the coding session changed |
| A review whose findings are all minor does not send the task back (a hotfix still needs `approve`) | [0022](decisions/0022-minor-only-review-does-not-send-the-task-back.md) | Tasks come back with a defect that a minor-only review had listed, or reviewers rarely grade their findings |
| The review and verify sessions run on the task's last recorded tier | [0016](decisions/0016-review-and-verify-follow-the-task-tier.md) | Reviews on the small tier miss findings the large tier finds |
| Every request is assessed and rewritten (user approves) before any dispatch; a pure router picks a named route (full, light, direct, answer) | [0015](decisions/0015-assess-then-route-each-request.md) | Most direct or answer routes end in a retry, or users reject most rewrites |

**MCP placement**

- MCP is an interface to the chat agent. It is not a way for the layers to talk to each other.
- The plugin reaches Core through `FactoryClient`, which is plain function calls. Core reaches the adapter through `Runtime`.
- The `workflow-state` server and the SDLC dispatch tools (`dispatch_*`, the knowledge tools, `run_tests`, `remove_worktree`) belong to the plugin.
- The generic dispatch tools (`list_platforms`, `get_usage`, `get_config`, `get_dispatch_result`, `cancel_dispatch`) may move to a Core interface later. Their names must not change.

**Still open**

- **Cost or token budget per stage.** A per-task budget is checked between dispatches (`budget` in config.json: warn or block). A single running session still cannot be stopped by tokens, only by the timeout. Read the usage numbers from real use to see which stage runs long (likely design or plan, since they explore the repo) before choosing a limit.
- **Triage accuracy.** The assessment measures `files_affected` and `has_precedent` on the repo, and the text guesses are kept beside them. Check `triage-log.jsonl` to see how far the text was off before changing the thresholds.
- **Two-way Jira sync.** Deferred on purpose.
- **Poll interval and auto-approve timeout defaults.** Pick real numbers once you see how long a plan or coding run typically takes.
- **Per-kind timeouts.** One `dispatch_timeout_minutes` applies to every dispatch; analysis stalls would be caught sooner with a shorter limit for analysis.
- **Streaming progress for Claude workers.** They print only at the end, so there is no live tail. Switching to a streaming output format would add one.
- **Edge-case review.** After a month of real use, run `edge-case-review` once and fold the recurring patterns into `policy.json`.

## What it deliberately does not do

- It never edits code itself and never merges or pushes.
- It has no embedded chat: chat stays in the user's AI tool.
- It is not a CI or CD system: it reads CI results and records deploys, and the repo's own pipeline runs them ([lifecycle-workflow.md](lifecycle-workflow.md)).
- It has no vulnerability scanner of its own: it runs the repo's audit and static-analysis commands.
- It does not track document versions or sync in the background: pulls and pushes are explicit, and a push is refused when the page version changed.
- It has no shared database for task state: a team shares through the ticket tracker, the documentation space and `shared_dir`.
- It has no embeddings, vector store or code index (see the decisions above for why and when to reconsider).
- It does not give worker sessions a way around the rules: the checks run in the server after each session.
