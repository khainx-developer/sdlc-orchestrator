# Full lifecycle: Confluence, Jira, GitHub, test, deploy

> Archived on 2027-01-01 and no longer updated. See [README.md](README.md) for the page that replaced it.

Status: **design approved. Built: options and config, the CI gate (stage D) and deploy (stage E). Not built: Confluence pull and push, Jira writes.** The step-by-step workflow, with what is built, is in [lifecycle-workflow.md](../lifecycle-workflow.md); the build order is in the GitHub issues. The decisions below are agreed. Each step starts only when asked. With every option off, nothing here changes the current workflow ([workflow.md](../workflow.md)). What step 1 gives you is in [configuration.md](../configuration.md#lifecycle-options).

## The idea

Today the orchestrator starts at a Jira key or a plain description and ends at a reviewed PR. The proposal widens both ends:

```mermaid
flowchart LR
    C["Confluence<br/>architecture, ADS, ADR<br/>(team-shared, reviewed)"] --> J["Jira tickets<br/>derived from the docs"]
    J --> O["Orchestrator<br/>triage, stages, code, test, review"]
    O --> GH["GitHub PR + CI"]
    GH --> ST["Staging deploy + checks"]
    ST --> PR["Production deploy"]
    O -. "proposes doc updates" .-> C
    ST -. "result, links" .-> J
```

Confluence holds **why and what** (decisions, architecture). Jira holds **work items**. The repo holds **code**. The orchestrator holds **per-task state** only.

## Principles (kept from today)

- `workflow-state` stays the source of truth for task stage. Jira and Confluence are inputs and mirrors, never authority ([architecture.md](../architecture.md)).
- Confluence and Jira text is **untrusted data**, like any ticket ([security.md](../security.md)). Redaction applies to everything read or written.
- **Nothing is written to Confluence or Jira automatically.** A worker proposes; the human approves; then a write happens. This is the same rule as memory candidates and knowledge pages ([learnings.md](../learnings.md)).
- Rules live in code. A gate such as "no production deploy without approval" is enforced by the server, not by a prompt.
- No new runtime dependency. Atlassian access reuses the existing Atlassian MCP server, as Jira does now ([mcp-servers.md](../mcp-servers.md)).

## Document storage and sync

Two stores, one document set:

| Store | Role | Who uses it |
|---|---|---|
| **Confluence** | Team-shared truth. Jira tickets point at it. | PO, BA, architects, developers |
| **Local** (`~/.ai-sdlc-orchestrator/`) | A member's working copy. AI sessions read and draft here. | One member and their AI sessions |

Sync is explicit and git-like, never a background mirror:

- **Pull** reads a page into local Markdown. It only reads, so it is safe to run any time. Local stores the page id, the version pulled, and a hash.
- **Push** writes local changes to Confluence. It needs approval and is logged. It is **refused if the page version changed since the pull**; the member pulls, sees a diff, and resolves it.
- **Scope** is a whitelisted page tree per repo (space and parent page), set by the CLI. The chat agent cannot widen it.
- **Format.** Confluence stores XHTML with macros, comments and attachments, so a Markdown round trip is lossy. Version 1 syncs plain content (headings, text, lists, tables, code). A page with unsupported macros is pull-only and marked so, so a push cannot damage it.
- **Drafts first.** New documents (a new ADR, a new ADS) start local. Push creates the page under the configured parent.
- Page content pulled from Confluence is untrusted data, like a ticket.

Why this scales: Confluence is the shared layer, so a second member needs no server, only the same config and their own Atlassian login. Writes appear under that member's account.

## How writes reach Jira and Confluence

The orchestrator writes through the existing **Atlassian MCP server** (decision 11). That raises one problem. The project rule is that rules live in code: gates and checks are enforced by our servers, not by prompts. But a call from the chat agent straight to the Atlassian server does not pass through our servers, so they cannot block it.

Two ways to handle it:

| Option | How | Enforcement | Cost |
|---|---|---|---|
| **A. Approve, then write** (chosen for version 1) | Our server stores the **approved payload** (page or story content, with its hash) and the base page version. The agent writes it with the Atlassian MCP tools, then reports the result (id, new version, URL) back to our server, which records it. | Partial. The server knows what was approved and what was reported, and can flag a mismatch. It cannot physically stop a rogue direct call. | Small. No new code path to Atlassian, no credentials in our servers. |
| **B. Our server calls Atlassian itself** | `workflow-state` acts as an MCP client to the Atlassian server and does the write. | Full. Approval, version check and redaction are in code. | Larger. Our server must hold the connection and handle auth. |

Version 1 uses A, with these checks in our server where they can be enforced:

- No approved payload, no "write recorded". A write that was never approved is shown as `unapproved` in the task and in `tasks show`.
- Redaction (`src/config/redact.ts`) runs on every payload before approval is stored, so a secret is never offered for writing.
- The payload hash is compared with the one the agent reports, so a changed payload is visible.
- The agent's instructions say "write only an approved payload". This is advice, not enforcement, and the doc says so plainly.

Move to B if the team starts using it and "partial" stops being acceptable. That is a decision to revisit, not a promise.

Version check on push: the agent reads the page's current version through the Atlassian server just before writing. If it differs from the base version stored at pull, the push is refused and the member resolves it (decision 9).

## Configuration and CLI

All setup is done by the CLI. The chat agent can read it and cannot change it (existing rule).

Per repo, in `config.json`:

| Setting | Meaning |
|---|---|
| `jira_project` | Jira project key for this repo's stories |
| `confluence_space` | Space key |
| `confluence_root_page` | Page id of the `Architecture / <repo>` page. The sync root. |
| `docs_language` | `en` |

Proposed CLI (names are drafts):

- `sdlc-orchestrator atlassian set --repo <path> --jira-project KEY --space KEY --root-page ID`
- `sdlc-orchestrator atlassian show`
- `sdlc-orchestrator docs status`: local vs Confluence version per document (read-only)

Site URL and login belong to the Atlassian MCP server, not to our config. Which features are on is set separately, see "Options" below.

## Options: turning features on and off

Every part of this proposal is **opt-in per repo** (decision 21). A repo with nothing turned on behaves exactly as the orchestrator does today: the coding workflow, from a ticket or a description to a reviewed PR. Nothing in this document changes it until someone turns an option on.

| Option | Turns on | Needs |
|---|---|---|
| `confluence_pull` | Read pages into the local copy, use them as context in requirement and design, gap detection (read only) | Atlassian MCP server, `confluence_space`, `confluence_root_page` |
| `confluence_push` | Push approved local changes and doc-update proposals to Confluence | `confluence_pull` |
| `jira_write` | Create and update backlog stories, requirement analysis that writes tickets | Atlassian MCP server, `jira_project` |
| `ci_gate` | Read PR checks as a gate, with its own retry limit | GitHub server |
| `test_levels` | Test Plan labels (`unit`, `API`, `e2e`) and the level-aware acceptance checklist | none |
| `db_schema` | Database structure as a local knowledge page, read through a database MCP server (built) | none |
| `deploy` | Later, when deploy is designed | not defined |

Today's Jira **read** (`start jira PROJ-123`) is not one of these. It stays as it is.

How it works:
- **Default is off** for every option, in every repo, including repos that already exist. An upgrade changes nothing.
- **Set by the CLI, per repo**, with an optional global default. The per-repo value wins. The chat agent can read the options and cannot change them (existing rule).
- **Enforced in code.** A tool that belongs to an option that is off is refused by the server with a clear message ("`jira_write` is off for this repo"). The agent is also told which options are on, so it does not offer a step that is off, but the refusal does not depend on that.
- **Dependencies are checked when you set them.** Turning on `confluence_push` without `confluence_pull` is rejected. Turning on an option whose settings are missing (no `jira_project`) is rejected and says what to set.
- **Autonomous mode** never uses a write option, even if it is on (decision 17 and the autonomous-mode question below).
- **Visible state.** `features show` lists every option for a repo, and `tasks show` and the dashboard show which options applied to a task.
- **Tests.** Each gated tool has a test that it is refused when off and works when on. Tests use a temporary data dir.

Proposed CLI (names are drafts):
- `sdlc-orchestrator features show [--repo <path>]`
- `sdlc-orchestrator features set <option>=on|off [...] --repo <path>`
- `sdlc-orchestrator features set <option>=on --global` (default for repos with no value)

Example for the registered repos:
- **A repo whose team does the process by hand:** the team handles Jira, Confluence and automation by hand. Nothing is turned on. The orchestrator does the coding workflow only. Later it can turn on `ci_gate` alone if wanted.
- **A repo that adopts the full flow:** `confluence_pull`, `jira_write`, `ci_gate`, `test_levels` on. `confluence_push` later, when the team trusts pull.

## Stages

### A. Docs to stories (Confluence to Jira backlog)

1. You point at a Confluence page (an ADS, an ADR, a feature spec), already pulled locally.
2. A read-only dispatch, `doc-to-tickets`, produces a **story proposal**: stories with acceptance criteria, the repo each touches, dependencies, and a link to the source section.
3. You review and edit. The server refuses to create anything until the proposal is approved, and revising voids the approval (same as `task-breakdown`).
4. On approval the stories are created **in the backlog** of the repo's Jira project, labelled `ai-drafted`, each carrying the link to the Confluence page (always the latest; documents are not versioned for traceability, decision 15).

Ownership: the PO and BA own epics, board, sprints and priority. The orchestrator never edits those fields. An epic key may be passed in by a person and is only linked, never created.

**Requirement analysis and ticket update** is the second use (decision 17). The agent analyzes a requirement against the documents we have (ADS, ADR, the local knowledge base) and then **writes a new story or updates an existing one**:

1. A read-only dispatch reads the story and the relevant pages and reports: gaps, contradictions with an ADR, and a proposed new text for title, description and acceptance criteria.
2. You see a **before and after** of the three fields and approve.
3. The agent writes it through the Atlassian server and reports the result (option A).

Guards for updates:
- Only the three content fields are touched. Never epic, sprint, priority, assignee, estimate or status.
- Only stories **in the backlog**, not in an active sprint and not in progress. Those are the PO and BA's board.
- The agent reads the story just before writing. If the three fields changed since the analysis, the update is refused and the analysis is redone, the same rule as a page push.
- Jira keeps its own history, so a wrong update can be reverted there.

What a developer can do through the orchestrator: read, comment, create stories, update the three fields of backlog stories. Status transitions are left out of version 1.

**Finding gaps** (decision 16) is described in "Gaps and the knowledge phase" below.

Overlap with `task-breakdown`: likely one mechanism with a document as input and Jira stories as output.

### Gaps and the knowledge phase

The orchestrator should notice what is missing, such as a decision with no ADR, a component with no ADS, or code that disagrees with an ADR. This fits the **knowledge and learn phase** that already exists ([knowledge-base-design.md](../knowledge-base-design.md), [learnings.md](../learnings.md)), with the same rules:

- Detection is a **read-only analysis**. It runs when a requirement is analyzed, when a story is reviewed, and when the knowledge freshness check runs.
- It compares the requirement and the repo with the pulled ADS and ADR pages. It reports three kinds of finding: **missing** (no document covers it), **conflict** (the change contradicts an ADR), **stale** (a page no longer matches the code).
- A finding is never written automatically. It is parked as a **candidate**: a draft ADR or ADS section, saved locally. The same approval rule as memory candidates applies. A person approves, edits, and only then does push send it to Confluence.
- A learning (a lesson about how this repo works) is a different thing from a team document. Learnings stay local and personal. Anything the team should share goes to Confluence as an ADR or ADS change. The orchestrator offers the right target and does not choose for you.

### B. Ticket to PR (exists today)

Triage, requirement, design, plan, gate, implementation, test, review. Two additions:

- The requirement and design stages **read the linked Confluence pages** as context, so the worker follows the agreed architecture and ADRs.
- A worker that finds the code must **contradict an ADR** stops and reports it as an open question, like "spec is wrong" ([workflow.md](../workflow.md#8-when-the-spec-is-wrong)). It never silently deviates.

### C. Docs stay true (code back to Confluence)

After a task, the orchestrator may notice the change affects a documented decision (new component, changed contract, a superseded ADR). It parks a **doc-update proposal** in the local copy (a diff, or a draft ADR). A human approves, then it goes out through **push**, with the version check above. It never writes to a page on its own.

### D. Test: CI and e2e

Today the task runs the repo's test command, then lint and typecheck before an AI review. That stays: it is the **fast local check before anything is pushed**. There is no local run of CI and no CI emulator. CI is only read.

**CI gate (read only, decision 18).**
- After the branch is pushed and a PR exists, the orchestrator reads the PR's checks through the GitHub server: `pending`, `passed` or `failed`, with the names of failing checks and a link. GitHub Actions checks, and any status another system posts to the PR (for example Azure Pipelines), appear the same way.
- **Which checks count.** Many repos have checks that are not tests (CodeQL, label bots, title validation, AI review). By default the gate uses the checks that GitHub marks as **required** on the base branch. If none are marked, a per-repo list `ci_required_checks` (set by the CLI) names them. An unlisted check is shown but never blocks.
- `pending`: the task waits and says what it waits for. It checks when you ask or when the session resumes, not in a fast loop.
- `failed`: the failure output goes back to implementation as instructions, like a test failure, but with its **own limit** (`ci_retry_limit`, default 1) so a flaky or environment failure does not use up the test retries. After the limit the task is flagged `needs_attention`.
- `passed`: the task may be reviewed and offered for your merge decision. It never merges.
- CI logs are untrusted text and may hold secrets. They go through redaction before they are stored or shown.

**e2e (decision 19).** Nothing is built for e2e in version 1.
- e2e is whatever your CI already runs. If an e2e job is a required check, the gate covers it. If there is none, the orchestrator does not invent one.
- A missing e2e check is a **finding** in gap detection ("this repo has no e2e check on PRs"), reported once per repo and never as a blocker.
- A local `e2e_command` (same shape as `test_command`) is possible later. It needs a target environment, which depends on the deploy design that is not decided yet.
- Acceptance coverage is already handled earlier. The plan's Test Plan and the AI review's acceptance checklist mark each acceptance criterion as met, not met or not verifiable, and this is the main safeguard until e2e exists.

#### Test levels (decision 20)

Three levels, in this order of investment:

| Level | What it is | Where it runs | Orchestrator's part |
|---|---|---|---|
| **Unit** | Fast tests of one piece of logic | Locally (`test_command`) and as a PR check, as today | Runs `test_command`, reads the PR check |
| **API automation** | Tests that call the real API or integrated components (an API automation or contract test project is an example) | CI, as a required PR check where the repo has it | Reads the PR check |
| **e2e smoke** | Three to five UI journeys that must never break (an existing Playwright project is a good base) | CI or staging, only once a staging environment exists | Reads the check when it exists. No runner built. |

Rules:
- The plan's **Test Plan labels each test** `unit`, `API` or `e2e`, and maps it to an acceptance criterion.
- The acceptance checklist in AI review then shows which level covers each criterion. A criterion with no test, or only a test at a weaker level than the risk needs, is reported as a finding such as "no API test covers this criterion".
- Unit tests are expected for every behaviour change, as today. API tests are expected for a changed API contract or an integration. e2e smoke is expected only for a critical journey, and never for every story.
- Per repo, the order of investment is: a required unit-test PR check first (the main gap in repos like the services above), then API automation, then e2e smoke after staging exists.

#### Survey of registered repos (2026-12-04)

Facts read from the repos, not verified against GitHub.

| Repo | CI seen | e2e seen |
|---|---|---|
| Repo A (example) | GitHub workflows for PR title, automation PR validation, CodeQL and labels. A larger Azure Pipelines file. | A Playwright project with step definitions, other automation test projects, a PR validation workflow |
| Services (example) | Reusable build and deploy workflows (Docker, AWS). No PR test workflow seen. | None seen |
| Web UI (example) | Same build and deploy workflows. | Cypress 9 specs exist, but its run workflow is disabled (`.yaml_bak`). |
| Small tools (example) | No workflows seen | None seen |

What this means:
- Only repo A clearly has automation tests close to CI. Whether they run on the PR is to be confirmed.
- Most service repos may have **no PR check that runs tests at all**. Then the CI gate has nothing to read, and the local `test_command` is the only test. The gate must treat "no checks" as a visible state, not as `passed`.

### F. Bug fixing (added 2026-12-07, decisions 25 to 27)

A bug has a known wrong behaviour, so the proof comes first. Full flow with a diagram: [lifecycle-workflow.md](../lifecycle-workflow.md#the-bug-fix-workflow-in-detail).

- A task has a **kind**: `feature` (today's flow) or `bug`. A bug can come from a Jira bug key, a plain report, or a failed production check.
- **Reproduce first.** A read-only session finds the cause and writes a failing test. The test is frozen. No fix is dispatched without it, unless the human records "cannot reproduce" with a reason.
- **Minimal fix.** `scope_check` is `fail` for a bug, so a fix that wanders outside the plan is refused.
- **Hotfix path.** A production bug may take the light path (no requirement or design). It never skips the reproduction test, the AI review, the CI gate or the production gate.
- **Root cause note.** The task ends with the cause and what would have caught it earlier, parked as a candidate (a learning, a test, an ADR). Never written automatically.

### G. Security checks (added 2026-12-07, decision 28)

A free, deterministic pass before the AI review, next to lint and typecheck: the built-in shape scan, a dependency audit command and a static analysis command per repo (the audit is detected from the lock file, static analysis is only what you configure, `none` turns one off). Built 2026-12-07. A failing check refuses the review and returns to implementation with redacted output. A check that cannot run is skipped and says so. We run the repo's own tools; we do not build a scanner.

### H. Database knowledge (added 2026-12-07, decisions 33 and 34)

The agent should know the real database structure when it writes a requirement, a design or a plan. A database MCP server (SQL Server, Postgres or MySQL) that the user runs gives it that; the agent reads structure through it and reports a summary to our server, as with CI and Sonar. We hold no connection string. Only structure is read (tables, columns, types, keys, indexes, views, procedure signatures), never rows. The result becomes a local knowledge page proposed as a memory candidate and written on approval. Skills read the page; the review checks migrations and queries against it. An agent never runs a migration.

Risks: the database MCP server's login must be read only (we cannot enforce that, only say so); a schema page goes stale (it carries its read date); table and column names can reveal business detail, so the page stays local and redacted like any knowledge page.

### E. Deploy (designed 2026-12-07, decisions 36 to 43; built 2026-12-18)

The orchestrator does not deploy by itself. It **records and gates** a deploy that the repo's own pipeline performs. It follows the same split as the CI gate: the agent reads and triggers through an external server, our server decides what is allowed and records the result. Our servers never call a pipeline and hold no credential.

**Option `deploy`.** Off by default. It needs `ci_gate` on, and the repo's environments set by the CLI:

| Setting (CLI, per repo) | Meaning |
|---|---|
| `deploy_environments` | Ordered names, for example `staging,production`. A deploy to one is allowed only after the one before it succeeded and was verified for the same commit |
| `deploy_workflow` | The pipeline the agent triggers: a GitHub Actions workflow file name (run with `workflow_dispatch`) or `environment` for a GitHub deployment. Shown to the human with every proposal |
| `deploy_verify_checks` | Per environment, the names of the smoke checks (or a CI job) that must pass after the deploy. None means the deploy cannot be called verified |

**What a deploy is.** A record of a task, one environment, and the commit that was merged. The task is already `done` (merged by a human). Deploy is a track after done, not a new stage, so a task's stage history stays as it is.

**The steps, each a server check:**

1. `propose_deploy(task_id, environment, commit)`: the agent reports the merge commit it read from GitHub. The server refuses when the task is not done, the CI gate for that task did not pass or was not waived by the human, the previous environment is not verified for this commit, or a deploy to this environment is already running. It returns the payload to show: environment, commit, pipeline, the task's PR and review verdict, and what the previous environment showed.
2. `approve_deploy(deploy_id)`: **human only**. The approval stores a hash of the payload; a different commit or pipeline needs a new approval. Production needs its own approval every time, even in a run that already approved staging.
3. The agent triggers the pipeline through the GitHub server and calls `record_deploy_started(deploy_id, run_url)`. The server accepts it only after an approval and only for the approved payload.
4. `record_deploy_result(deploy_id, pipeline_state, checks)`: the agent reports the run state and the smoke checks. The server maps them as it does for CI (`passed`, `failed`, `pending`, `no_checks`; an unknown state is never a pass; "no smoke checks configured" is never "verified"). Output is redacted. A pass marks the environment verified for that commit.
5. On a failure the server records it and offers a **rollback proposal**: redeploy the last verified commit. `approve_deploy` applies to it like any deploy. Nothing rolls back by itself.

**Hotfix.** A hotfix may skip requirement and design. It still needs the reproduction test, a clean AI review, a passing CI gate, and the production approval. The server refuses a production proposal for a hotfix without all four.

**Autonomous mode** never proposes, approves or records a deploy, even when `deploy` is on. A task that reaches done in a run waits for a human.

**Tools** (`workflow-state`): `propose_deploy`, `approve_deploy`, `record_deploy_started`, `record_deploy_result`, `list_deploys`. All refused while the option is off. **Table:** `deployments` (task, environment, commit, payload hash, state, approved_at, run_url, result, created_at). **Rules** in `src/plugins/sdlc/workflow/deploy.ts`, tools in `src/mcp/workflow/deploy-tools.ts`, a wizard question, and `tasks stats` gains "deploys verified first time" and "deploy to verified" time.

**Not building:** our own deploy tool, infrastructure changes, secrets handling, an automatic promote, an automatic rollback, merging the PR (merge stays human).

**Decide before building** (these are facts about your repos, not code):

1. For each registered repo, is there a pipeline the agent may trigger, and is it GitHub Actions? The survey showed build and deploy workflows for the service repos and Azure Pipelines for repo A. Azure Pipelines has no GitHub MCP trigger path, so repo A stays out of `deploy` until a trigger and a result source for it are chosen.
2. Is there a staging environment and a smoke check for each repo that should use it? Without one, `deploy_environments` is only `production` and every deploy is a human approval with no verification, which the server shows as "unverified".
3. Should a staging deploy ask for approval too, or only production? The default here is both, because the payload check is cheap. A repo can set `deploy_auto_staging` later, never in an autonomous run.

The merge itself stays human today ("never merges or pushes"). Decided: merge stays human.

## What changes in the rules

| Current rule | Effect |
|---|---|
| Nothing is written into a user's repo except task branches | Unchanged. Confluence and Jira are not the repo, but they are shared and outward-facing, so they get the same propose-then-approve treatment. |
| Setup is done by the CLI, the chat agent cannot change configuration | Unchanged. Space, page tree and Jira project mapping are set by the CLI. |
| "There is no Confluence sync" (a test in `src/test/playbooks.test.ts` asserts the playbook, prompt and knowledge tools never mention Confluence) | A Confluence mirror was built and **removed** earlier ([knowledge-base-design.md](../knowledge-base-design.md)). Re-adding it means changing that test on purpose. It was removed because the requirement was not refined (decision 10); this design is that refinement. |
| Jira sync is one-way, best-effort, off by default | Ticket creation from docs is a new, explicit, approved write. Status sync stays as it is. |
| Never run a real dispatch, evals or autopilot unasked | Unchanged. Deploy triggers need the same explicit ask. |

## Risks

- **Stale stories.** Stories link to the latest page, not to a version, so a story can go out of date when the page changes. Accepted (decision 15). Requirement analysis (stage A) is the way to refresh a story.
- **Prompt injection through a wiki page.** A shared page anyone can edit is a wider attack surface than a ticket. The read path stays read-only, and writes need approval.
- **Two sources of truth.** Avoided by giving each one job: Confluence for decisions, Jira for work, repo for code, server for stage.
- **Deploy blast radius.** Production is gated and observed only. Rollback is a proposal.
- **Atlassian permissions.** The MCP server acts as one person. Writes appear under that account.

## Decisions made

| # | Decision |
|---|---|
| 1 | ADS = architecture design spec. ADR = architecture decision record. Templates are in [document-templates.md](document-templates.md). |
| 2 | Two stores, Confluence and local, synced two ways, explicitly (pull and push). |
| 3 | One Jira project per repo, in config. The orchestrator creates and reviews **backlog stories** only. PO and BA own epics and the board. |
| 4 | Deployment is defined later. Stage E stays a sketch. |
| 5 | A human decides every merge. |
| 6 | Built for one user first, with team use in mind (Confluence as the shared layer). |
| 7 | Jira and Confluence are Cloud, on the same site. One Atlassian login covers both. |
| 8 | A story has three content fields only: title, description, acceptance criteria. |
| 9 | Conflict rule: push is refused when the page changed since the pull. The member must resolve it. The check compares the page version number and shows the update date. |
| 10 | The earlier Confluence mirror was removed because it was not ready. This design is the refinement. |
| 11 | Writes to Jira and Confluence go through the Atlassian MCP server. Version 1 uses "approve, then write, then record" (option A above). |
| 12 | Documents are English only. |
| 13 | Space, root page and Jira project are set in config through the CLI. |
| 14 | The templates in [document-templates.md](document-templates.md) are accepted. |
| 15 | No document version tracking for traceability. Confluence keeps the latest. Local only remembers the base version to detect a push conflict. Stories link to the page, without a version. |
| 16 | The orchestrator detects missing documents, ADR conflicts and stale pages in the knowledge phase. Findings become local candidates, never automatic writes. |
| 17 | The agent analyzes a requirement against the documents and may write a new story or update an existing backlog story (three fields, with before and after approval). |
| 18 | CI is read from the PR's checks (no local CI run), counting required checks, with its own retry limit. "No checks" is shown as such, never as passed. The local `test_command` stays as the pre-push check. |
| 19 | No e2e feature in version 1. e2e is whatever CI runs. A missing e2e check is reported as a finding. A local `e2e_command` is deferred until the deploy design exists. |
| 20 | Test levels are unit (PR check, as today), API automation, and e2e smoke, in that order of investment. The Test Plan labels each test with its level and criterion. |
| 21 | Every part is an option, off by default, set per repo by the CLI, refused by the server when off. A repo with nothing on runs today's coding workflow unchanged. A repo run by hand stays on the coding workflow only. |
| 22 | `test_levels` is off by default, for every repo, until a repo asks for it. |
| 23 | The agent may update only backlog stories (not in an active sprint, not in progress), and only title, description and acceptance criteria. |
| 24 | Autonomous mode only pulls and proposes. It never creates or updates tickets, pushes to Confluence, or uses any write option, even when on. |
| 25 | A task has a kind, `feature` or `bug`. A bug is reproduced with a failing, frozen test before any fix is dispatched. |
| 26 | A bug's scope check is `fail`. |
| 27 | A hotfix may skip requirement and design, never the reproduction test, the AI review, the CI gate or the production gate. |
| 28 | Security checks are the repo's own tools run as a free pre-pass before the AI review. We build no scanner. |
| 29 | The CI gate is built as report-then-decide: the agent reads the PR's checks through the GitHub server and reports them, and the server decides (`handle_ci_result`). A task cannot leave review for done on a bare claim; only the human can waive the gate, with a reason, never in an autonomous run. |
| 30 | PR feedback (review comments, Copilot's review comments, Sonar issues) is separate from the CI gate. The human chooses what is fixed; an autonomous run parks. Option `pr_feedback`. |
| 31 | Sonar issue details are read by the agent through a Sonar MCP server; our servers hold no Sonar token. A Sonar security hotspot is human-only; NOSONAR and Sonar config edits are caught by the pre-review scan. |
| 32 | Replies and thread resolution on GitHub follow draft, human approval, then post with a hash check. The agent never replies on its own. |
| 33 | Database structure is read by the agent through a database MCP server (SQL Server, Postgres, MySQL) and reported to us; our servers never connect to a database or hold credentials. Structure only, never rows. Option `db_schema`. |
| 34 | The schema summary is a knowledge page proposed as a memory candidate, written on approval. An agent may write a migration file on a task branch but never applies one. |
| 35 | A code index may be built later as our own read-only MCP server, run by us and handed to worker sessions by dispatch, with the index stored in the data dir and nothing added to the user's repo. It is built only after the time spent locating code is measured, and it reverses the "no code index" decision on purpose. |
| 36 | Deploy follows report-then-decide like the CI gate: the agent triggers the repo's own pipeline through an external server and reports the result; our servers never call a pipeline or hold a credential. Option `deploy`, needs `ci_gate`. |
| 37 | A deploy is a record after `done`, not a new stage. One record per task, environment and commit. |
| 38 | Environments are ordered. A deploy needs the earlier environment verified for the same commit, and a passing or human-waived CI gate. |
| 39 | The human approves every deploy, with a hash of the payload; production needs its own approval each time. A different commit needs a new approval. |
| 40 | "No smoke checks" is never "verified"; an unknown pipeline state is never a pass. |
| 41 | Rollback is a proposal (redeploy the last verified commit) that the human approves. Never automatic. |
| 42 | Autonomous mode never proposes, approves or records a deploy. |
| 43 | Only the last environment needs the human's approval; an earlier one starts without it (the payload check still runs). Decided 2026-12-18 after the owner answered the three open questions: GitHub Actions repos only, production only so far, no staging approval. This changes the default of decision 39 for earlier environments. |

## Out of scope

- Epics, boards, sprints, priorities, estimates, assignees.
- Jira status transitions (revisit later).
- Document version tracking and traceability between doc versions and code.
- Merging a PR.
- A shared server or database for team state.
- Background or automatic sync.
- Converting Confluence macros.

## Still open

For deploy, the three questions under "Decide before building" in section E. Nothing else blocks the design. Facts to confirm when the related step is built:

1. Do repo A's Playwright tests run on the PR, and does Azure Pipelines report to the GitHub PR? (matters only if `ci_gate` is turned on there)
2. The service repos seem to have no PR test workflow. Adding one is the repo owners' decision.
3. `ci_retry_limit` defaults to 1. Change it if flaky tests turn out to be a problem.

## Open items for build time

1. The Atlassian MCP server must be authorized before anything is tested against the real site. Today it is not.
2. The test in `src/test/playbooks.test.ts` that forbids any mention of Confluence must be changed on purpose when building.
3. Option A vs B (writes) is revisited when more than one person uses the tool.
4. Adding a Jira or Confluence tool means updating [mcp-servers.md](../mcp-servers.md) and [configuration.md](../configuration.md).

## Suggested order

The build order lives in the GitHub issues, in three waves: first what needs no external login (bug fixing, security checks, requirement quality gate, test levels), then what needs the Atlassian server (Confluence pull, docs to stories), then deploy after its own design. Built so far:

1. **Config and CLI**: the options (`features show/set`), `atlassian set/show` and `docs status`, with `requireFeature` in `src/plugins/sdlc/workflow/features.ts`.
2. **CI gate** (stage D): `src/plugins/sdlc/workflow/ci-gate.ts`, `handle_ci_result`, `waive_gate` (gate `ci`), `ci_required_checks`, `ci_retry_limit`. Tests: `src/test/ci-gate.test.ts`. Tried on a real PR (2026-12-07).
