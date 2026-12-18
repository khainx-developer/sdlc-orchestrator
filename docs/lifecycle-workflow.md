# The full lifecycle, step by step

The target workflow: from a document to a running, watched release, and from a bug back to a fix. This page says **what happens at each step, who does it, what the server enforces, and whether it is built**. The reasons and decisions are in [lifecycle-design.md](lifecycle-design.md). The order of work is in the GitHub issues.

Every part that touches a shared system (Confluence, Jira, CI, deploy) is an option per repo, off by default ([configuration.md](configuration.md#lifecycle-options)). A repo with nothing on runs the coding workflow ([workflow.md](workflow.md)) unchanged.

## The loop

```mermaid
flowchart TD
    subgraph KNOW["1. Know"]
        DOC["Docs: ADS, ADR, specs<br/>(Confluence + local copy)"] --> GAP["Gap check<br/>missing, conflict, stale"]
    end
    subgraph PLAN["2. Plan the work"]
        REQ["Requirement control<br/>analyze against docs"] --> STORY["Stories in the Jira backlog<br/>you approve, then written"]
    end
    subgraph BUILD["3. Build"]
        TRI["Triage"] --> ANA["Requirement, design, plan"] --> IMP["Implement<br/>(tests first, scope check)"] --> TST["Test<br/>unit, API, e2e"] --> SEC["Security checks"] --> REV["AI review"]
    end
    subgraph SHIP["4. Ship"]
        PR["PR"] --> CI["CI gate"] --> MRG["Human merge"] --> STG["Staging deploy + verify"] --> PRD["Production deploy<br/>(human gate)"]
    end
    subgraph RUN["5. Run and learn"]
        MON["Watch<br/>checks, alerts, bug reports"] --> BUG["Bug intake"]
    end
    GAP --> REQ
    STORY --> TRI
    REV --> PR
    PRD --> MON
    BUG -->|"reproduce first"| TRI
    IMP -. "doc-update proposal" .-> DOC
    BUG -. "missing or wrong doc" .-> DOC
```

The loop closes in two places: a **bug** re-enters at triage with a reproduction first, and a finished task **proposes a document update** back to Confluence. Nothing writes to a shared system without a human approving the exact content.

## Who does what

| Actor | Does |
|---|---|
| **You** | Approve what leaves the machine (a ticket, a page, a deploy), answer open questions, merge, decide production |
| **Orchestrator agent** | Chooses the next step, shows numbered options, calls tools. Never edits files, never analyzes deeply |
| **Servers** (`workflow-state`, `dispatch`) | Hold state and enforce every rule: gates, approvals, retry limits, scope, option checks, redaction |
| **Worker AI sessions** | Read-only analysis and proposals; coding sessions on a task branch |
| **External systems** (Atlassian, GitHub, CI, deploy pipeline) | Reached through their own MCP servers or the repo's own pipeline. Their text is untrusted data |

## Phase 1. Know: documents and gaps

| Step | What happens | Enforced by the server | Option | Status |
|---|---|---|---|---|
| 1.1 Pull | A Confluence page tree (ADS, ADR, specs) is read into local Markdown. Page id, version and hash are kept | Read only. Scope is the configured root page, set by the CLI | `confluence_pull` | Not built (backlog 5) |
| 1.2 Use as context | Requirement and design sessions read the pulled pages. A worker that must contradict an ADR stops and asks | Pages are untrusted data, redacted | `confluence_pull` | Not built (backlog 5) |
| 1.3 Gap check | A read-only session compares requirement and repo with the pages: **missing**, **conflict**, **stale** | Findings become local candidates, never writes | `confluence_pull` | Not built (backlog 5) |
| 1.4 Local knowledge | Project knowledge pages, learnings, repo instruction files | Candidates need approval | none | **Built** ([knowledge-pipeline.md](knowledge-pipeline.md)) |

## Phase 2. Plan the work: requirement control and tickets

This is where AI controls the requirement. It never decides; it analyzes, proposes and shows a before and after.

| Step | What happens | Enforced by the server | Option | Status |
|---|---|---|---|---|
| 2.1 Intake | A Jira key or a plain description. Ticket text is read as data | Redacted | none | **Built** |
| 2.2 Requirement analysis | A read-only session checks the requirement against the docs and the repo: gaps, contradictions with an ADR, vague acceptance criteria, missing non-functional needs. It proposes new text for title, description and acceptance criteria | Output is a document with open questions; you answer them | `confluence_pull` for the docs part | Partly built (analysis exists; docs input is backlog 5) |
| 2.2a Requirement quality gate | A story with no testable acceptance criteria, or with unanswered blocking questions, cannot leave the requirement stage | Code check on the requirement document (`check_requirement`); only the human can waive it, with a reason, for that version of the document (`waive_requirement_gate`) | none | **Built** |
| 2.3 Docs to stories | From an ADS or a feature page, a session proposes stories: acceptance criteria, repo, dependencies, link to the source section | Nothing is created until the proposal is approved; a revision voids the approval | `jira_write` | Not built (backlog 6) |
| 2.4 Write to Jira | After approval the agent creates backlog stories, label `ai-drafted`, with the page link. Existing backlog stories get a before and after on three fields only | Approved payload and hash stored; redaction; version check before an update; backlog stories only; never epic, sprint, priority, status | `jira_write` | Not built (backlog 6) |
| 2.5 Big story split | A big requirement is split into reviewed child tasks | Parts are not created until you approve | none | **Built** |

## Phase 3. Build: ticket to reviewed code

| Step | What happens | Enforced by the server | Status |
|---|---|---|---|
| 3.1 Triage | Five flags, measured on the repo by a read-only session; the server picks light or heavy | Policy rules, not the prompt | **Built** |
| 3.2 Analysis | Requirement, design, plan as versioned documents | Read-only twice; heavy tasks cannot skip a stage | **Built** |
| 3.3 Approval gate | A risky plan waits for you | Implementation refused until approved; a revision voids it | **Built** |
| 3.4 Tests first | Optional: failing tests written and frozen from the Test Plan | Frozen files checked afterwards | **Built** |
| 3.5 Implement | Coding session on `story/<id>`, never `main`; optional worktree | Scope check against the plan, branch check, spec-wrong return | **Built** |
| 3.6 Test | Repo test command, capped retries | `max_test_retries` | **Built** |
| 3.7 Test levels | Test Plan labels each test `unit`, `API` or `e2e` and maps it to an acceptance criterion; review reports weak coverage | Option check; the server checks the labels, the criterion each test covers and that every criterion is covered, before implementation starts (`check_test_levels`); only the human can waive it (`waive_test_levels_gate`). The review is handed the level of each criterion | **Built** (option `test_levels`) |
| 3.8 e2e | Optional session that writes e2e tests and runs them | Writes only inside `e2e_paths`; the server runs the command | **Built** |
| 3.9 Security checks | Free deterministic pass before the AI review: dependency audit, static analysis command, the built-in shape scan | Failing check refuses the review; output redacted; a check that cannot run is skipped and says so; new or changed dependencies are named for the reviewer | **Built** (`dependency_audit_command`, `static_analysis_command`; the C# shape check and the NOSONAR scan exist) |
| 3.10 AI review | Independent read-only review with verdict, findings and an acceptance checklist; automatic fix loop | `review_retry_limit` | **Built** |

## Phase 4. Ship: PR, CI, merge, deploy

| Step | What happens | Enforced by the server | Option | Status |
|---|---|---|---|---|
| 4.1 PR | The coding session opens the PR; the agent records `pr_number` | Branch is never `main` | none | **Built** |
| 4.2 CI gate | The agent reads the PR's checks through the GitHub server and reports them with `handle_ci_result`. Only **required** checks count (GitHub's, else `ci_required_checks`). No checks and no required checks are shown as such, never as passed. Pending is not stored | The server decides pass, fail or pending. A task cannot leave review for done until the gate passed or you waived it | `ci_gate` | **Built** (server side and agent instructions; see below) |
| 4.3 CI failure | The redacted failure output goes back to implementation as instructions, with its **own** limit `ci_retry_limit` (default 1). After the limit the task is `needs_attention` (parked in an autonomous run) | Limit and redaction in code; not a test retry | `ci_gate` | **Built** |
| 4.3a PR feedback | Reviewer comments, Copilot review comments and Sonar issues are read by the agent and reported with `report_pr_feedback`. **You** choose per item: fix, reply only, dismiss. A Sonar security hotspot is human-only. Approved items go to a coding session (`pr_feedback_retry_limit`, default 2 rounds). Replies are drafted, approved by you, then posted | Only the human decides; untrusted authors need confirmation by name; text is redacted and treated as data; NOSONAR and Sonar config edits fail the pre-review scan; done is blocked while feedback is open | `pr_feedback` | **Built** (try it on a real PR) |
| 4.4 Merge | You merge. The orchestrator never merges or pushes | Not available as a tool | none | By design |
| 4.5 Release notes and Jira link | Once merged, a summary of what changed is drafted and linked on the ticket | Approve, then write | `jira_write` | Not built (backlog 9) |
| 4.6 Staging deploy | After merge, trigger the repo's own pipeline and watch it. The pipeline owns the credentials | Trigger only with an explicit ask; result recorded | `deploy` | Built (option `deploy`; the setup question and `tasks stats` numbers are not) |
| 4.7 Verify | After staging: smoke checks read from CI or a command; a failure blocks promotion | Result recorded; gate in code | `deploy` | Built (option `deploy`; the setup question and `tasks stats` numbers are not) |
| 4.8 Production | A **human gate** recorded by the server. Rollback is offered as a proposal, never automatic | Gate in code; autonomous mode never deploys | `deploy` | Built (option `deploy`; the setup question and `tasks stats` numbers are not) |

What 4.2 means in practice. The agent is told how (system prompt), but the rule is in `Workflow.handleCiResult` and in the review-to-done check, so a prompt that forgets cannot skip it. The server does not call GitHub itself (the same "approve, then write" split as Atlassian, [lifecycle-design.md](lifecycle-design.md#how-writes-reach-jira-and-confluence)); it decides from what the agent reports, and a task cannot be marked done on a bare claim. The one escape is `waive_ci_gate`: your say-so, a reason, logged, and refused in an autonomous run.

## Phase 5. Run and learn: bugs, incidents, docs

| Step | What happens | Enforced by the server | Option | Status |
|---|---|---|---|---|
| 5.1 Bug intake | A bug (Jira bug, plain report, a failed production check) becomes a task of kind **bug** | Kind is recorded; the bug path below applies | none | **Built** (`create_task` kind `bug`; an error tracker as a source is not) |
| 5.2 Reproduce first | A read-only session finds the cause and specifies a **failing test** that shows the bug; a test-authoring session writes it. No fix is dispatched without it, unless the bug cannot be reproduced and you say so | Tests-first is forced on for a bug; the frozen test must fail for the right reason | none | **Built** (`bug-reproduction` skill, `record_bug_reproduction`) |
| 5.3 Minimal fix | A coding session fixes the cause only. Scope check is `fail` for a bug: touching files outside the plan is refused | Scope check, frozen test | none | **Built** |
| 5.4 Regression check | The new test and the whole suite pass; CI gate as usual | As in phases 3 and 4 | none | **Built** (the frozen test is part of the suite; CI gate as usual) |
| 5.5 Hotfix path | A production bug may skip requirement and design (light path) but never the reproduction test, the AI review, the CI gate or the production gate | Policy path, no skipping of the four | `deploy` | Partly built: light start, reproduction, AI review and CI gate are enforced; the production gate is built with the option `deploy` |
| 5.6 Root cause note | The task ends with a short root cause and what would have caught it earlier, parked as a candidate (a learning, a test, an ADR) | Candidates need approval | none | **Built** (`record_root_cause`) |
| 5.7 Doc update proposal | A change that affects a documented decision parks a diff or a draft ADR locally. A human approves; push sends it with a version check | Push refused if the page changed since the pull | `confluence_push` | Not built (backlog 8) |
| 5.8 Learn | Recurring problems become rules through `edge-case-review` | Approval | none | **Built** |
| 5.9 Measure | Cycle time per stage, retries, CI first-pass rate, review overrule rate, cost per task | Read only | none | Partly built (cost, usage, review stats; no cycle time or CI rate) (backlog 10) |

## The bug-fix workflow in detail

A bug is not a small feature. It has a known wrong behaviour, so the proof comes first.

```mermaid
flowchart LR
    B([Bug report]) --> K["Task kind: bug"] --> RP["Reproduce<br/>read-only session"]
    RP -->|"cannot reproduce"| Q["Ask you:<br/>more info, or park"]
    RP -->|"failing test written"| F["Freeze the test"] --> FX["Minimal fix<br/>scope: fail"]
    FX --> T["Test + full suite"] --> R["AI review"] --> PR["PR + CI gate"]
    PR --> H{"Production bug?"}
    H -->|yes| HP["Hotfix path:<br/>human production gate"]
    H -->|no| N["Normal release"]
    HP --> RC["Root cause note"]
    N --> RC
```

Rules that are code, not prompt (`src/plugins/sdlc/workflow/bug.ts`, `dispatch_coding_task`):
- No fix dispatch while the reproduction test is missing, except when you record "cannot reproduce" with a reason.
- The reproduction test is frozen: the fix may not edit it.
- A bug's scope check is `fail`.
- A hotfix never skips the reproduction test, the review, the CI gate or the production gate.

## What stays human, always

Merging a PR. Approving a ticket, a page write or a deploy payload. Production. Waiving a gate. Changing configuration (the CLI does that). An autonomous run never uses a write option, never deploys, and never waives a gate.

## How a change to this page is made

Each phase item above is one GitHub issue. When an item ships, its status here changes to **Built**, the issue is closed, and docs/features.md records it.
