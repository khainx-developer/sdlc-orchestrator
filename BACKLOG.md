# Backlog

Work not done yet, in the order to build it. Move an item to the feature list in docs/features.md when it ships, and delete it here. The full step-by-step workflow each item belongs to: [docs/lifecycle-workflow.md](docs/lifecycle-workflow.md). Reasons and decisions: [docs/lifecycle-design.md](docs/lifecycle-design.md).

Every shared-system part (Jira, Confluence, CI, deploy) is an option per repo, off by default, refused by the server when off. Each item starts only when asked.

## On hold: waiting for your test feedback (2026-12-07)

Built since the last real-world test, all passing the unit tests, none tried on a real repo yet. Run `npm run build`, then `sdlc-orchestrator install --target <tool>`, open a new chat, and try these. Tell me what surprised you; fix real shapes first, build nothing new until then.

| Try | How | Look for |
|---|---|---|
| Setup wizard | `sdlc-orchestrator setup --repo <path>` | Questions in a sensible order, the plan lists every change, nothing written until you confirm, the install offer at the end works |
| Models per role, `retry_model` | Wizard, or `config set coding_model <m>` and `config set retry_model <m>`; `model show` | A retry after failed tests uses the stronger model (see `dispatches/<id>/meta.json`) |
| Bug workflow | "fix this bug: ..." | Failing test written and frozen first; no fix dispatched without it; fix stays inside `target_files` |
| Requirement quality gate | A story with a vague criterion or an open question | The server blocks leaving requirement and says why; waiving needs your reason |
| Test levels | `features set test_levels=on --repo <path>`, then a plan | Test Plan items need `[unit]`, `[api]`, `[e2e]` or `[none]` plus `AC<n>`; the review gets the level of each criterion |
| Security checks | Make a coding task add a dependency | Audit and static analysis run before the AI review; a missing tool is skipped, not a finding |
| CI gate and PR feedback (item 0) | A real PR with Sonar and Copilot comments | Comment ids, Sonar issue types, resolved and outdated flags; fix what the real shapes show |
| Database structure | `features set db_schema=on`, a read-only database MCP server | The agent reports structure only; you see a proposal; the page is saved only after you approve |
| Process numbers | `sdlc-orchestrator tasks stats`, `sdlc-orchestrator ui` (Process tab) | Numbers match what you remember; stage hours look right |

Not started, waiting for your answers: deploy (three questions at the end of [docs/lifecycle-design.md](docs/lifecycle-design.md#e-deploy-designed-2026-12-07-decisions-36-to-42-not-built)), the Atlassian wave (needs the Atlassian server authorized), the code index (only if `tasks stats` shows analysis spends its time locating code).

Known: `shared-dir-concurrent.test.ts` failed once under load (not reproduced in 24 parallel runs). The likely cause, a Windows `EPERM` on a lock folder being deleted, is now retried in `withFileLock`; if it fails again, send me the output.

## Where we are

| Phase | Covered |
|---|---|
| Know | Local knowledge pages, learnings, repo instructions, **database structure** (`db_schema`: read through a database MCP server, saved only when you approve). **Not** Confluence |
| Plan the work | Jira read, triage, requirement, design, plan, approval gate, big-story split, **requirement quality gate** (testable criteria, no open question left, human-only waiver). **Not** requirement control against docs, **not** writing stories |
| Build | Tests first, test levels (`test_levels`), scope check, coding on a branch or worktree, test retries, e2e step, lint and typecheck, shape check, secret scan, independent AI review with automatic fix loop |
| Ship | PR is opened by the coding session. **PR feedback built** (`pr_feedback`: reviewer and Copilot comments, Sonar issues, the human chooses, replies need approval). **CI gate built and tried on a real PR** (`ci_gate`: `handle_ci_result`, `waive_ci_gate`, `ci_required_checks`, `ci_retry_limit`). **Not** deploy |
| Run and learn | Edge-case review, memory candidates, cost and review stats. **Bug workflow built** (kind `bug`: frozen failing test before any fix, minimal fix with scope check `fail`, hotfix path, root cause note), **not** post-deploy feedback |

## Build order

Wave 1 needs no external login, so it can start now and is testable offline. The second wave needs the Atlassian MCP server authorized. Deploy needs a design first.

### Next, before wave 1

0. **Try PR feedback on a real PR, then add what it shows.** It is built and tested with fed-in data. Run it on a PR with Sonar and Copilot comments (GitHub server and a Sonar MCP server read through the agent) and fix what the real shapes show: comment ids, Sonar issue types, resolved and outdated flags. Then, if it proves useful: a `pr-feedback-triage` read-only skill that sorts comments into fix, answer, disagree and out of scope before you decide; and an autopilot wake-up that re-reads PRs of tasks waiting in review (costs tokens, so only after the manual flow is trusted).

### Wave 1: no external login needed (done)

Bug-fix workflow, security checks before the review, the requirement quality gate and test levels are built. Everything left needs a login or a design of its own.

### Wave 2: needs the Atlassian MCP server authorized

Before building: authorize the Atlassian server, and change the "no Confluence" test in `src/test/playbooks.test.ts` on purpose.

5. **Confluence pull and gap check** (option `confluence_pull`).
   - Pull a page tree into a local Markdown copy (page id, version, hash). Read only. Scope is the root page set by the CLI.
   - Requirement and design sessions read the pages. A worker that must contradict an ADR stops and asks.
   - Gap check: **missing**, **conflict**, **stale**. Findings become local candidates, never writes.
   - `docs status` then has something to compare.

6. **Docs to stories, and requirement control** (option `jira_write`). This is where AI controls the requirement and builds tickets from knowledge.
   - A `doc-to-tickets` read-only session turns an ADS or a feature page into a story proposal: acceptance criteria, repo, dependencies, link to the source section. Nothing is created until you approve; a revision voids the approval.
   - Requirement analysis of an existing story against the docs: gaps, contradictions, a proposed new text. You see a before and after.
   - Write through the Atlassian server with the approve-then-write split: the server stores the approved payload and its hash and records the result. Redaction first. Backlog stories only; only title, description and acceptance criteria; label `ai-drafted`; version check before an update.
   - Not building: epics, boards, sprints, priority, estimates, assignees, status changes.

### Wave 3: after a design of its own

7. **Deploy: record, gate, verify** (option `deploy`, [design](docs/lifecycle-design.md#e-deploy-designed-2026-12-07-decisions-36-to-42-not-built), decisions 36 to 42). Designed; build after you answer the three questions at the end of that section (which repos have a triggerable pipeline, a staging environment with a smoke check, and whether staging needs its own approval).
   - Report-then-decide like the CI gate: the agent triggers the repo's own pipeline through the GitHub server, our server records and decides, and holds no credential.
   - Tools `propose_deploy`, `approve_deploy` (human only, payload hash), `record_deploy_started`, `record_deploy_result`, `list_deploys`; table `deployments`; rules in `src/workflow/deploy.ts`; settings `deploy_environments`, `deploy_workflow`, `deploy_verify_checks`.
   - Ordered environments, verified per commit; production approval every time; rollback is a proposal; a hotfix needs reproduction, review, CI and the production approval; autonomous mode never deploys.
   - Tests: no deploy before CI passed or was waived; no production before staging verified for that commit; a changed commit voids the approval; "no smoke checks" is not verified; autonomous refused; off means every tool is refused.

8. **Push to Confluence and doc-update proposals** (option `confluence_push`). A finished task that changes a documented decision parks a diff or a draft ADR locally. A human approves; push is refused if the page version changed since the pull. Plain content only; a page with unsupported macros is pull-only.

9. **Release notes and ticket links.** After a merge, draft what changed, link the PR and the deploy on the Jira ticket. Approve, then write. Needs 6 and 7. (Item 10, measuring the process, is built as `tasks stats`.)

### Wave 4: reverses a recorded decision, so measure first

12. **Code index as our own MCP server** (`code-index`, a third server next to `workflow-state` and `dispatch`). We run the index; the repo owner sets up nothing.
   - **Why it is here and not built:** [architecture.md](docs/architecture.md#decisions-and-when-to-revisit-them) says "No code index" and AGENTS.md forbids an indexer. This item is the revisit. Before building, change that decision and the AGENTS.md line on purpose.
   - **Measure first:** item 10 shows time per stage. Start only if analysis sessions spend most of their time locating code (`duration_ms` in a dispatch's `meta.json`).
   - **The repo layer stays plain.** No config, hook, file or tool is added to the user's repo. The index lives under `~/.ai-sdlc-orchestrator/` (the "nothing written into a user's repo" rule holds), and dispatch hands the `code-index` server to a worker session itself, as it does the other servers. A repo is indexed by `sdlc-orchestrator index <repo>` or on first use; the setup wizard offers it.
   - **Index:** tree-sitter symbols (definitions, references, imports, signatures) per file, keyed by file hash so a branch or worktree only re-reads changed files. Search by name or by a text query (SQLite FTS5, as today for precedent). Tree-sitter ships as a WASM package: the one new dependency, to be approved when this starts.
   - **Vector search last, and only if measured.** Start with symbols plus FTS5; add embeddings only if keyword misses are shown (`list_zero_hit_searches` style log). It needs a local embedding model and a vector store inside SQLite; no hosted service, no code leaves the machine.
   - **Tools (read only):** `find_symbol`, `find_references`, `outline_file`, `search_code`, `index_status` (commit indexed, files, age). Output is redacted and treated as data, like any repo text.
   - **Tests:** the index follows a branch change; a deleted file leaves no hits; a secret in a file is redacted in results; nothing is written in the repo; off means every tool is refused.
   - **Alternative that costs nothing:** install an existing code-index MCP server into the worker platform's config. Try it first; it shows whether an index helps at all.

## Tool health (not lifecycle, but it carries the claim)

Do these alongside Wave 1. A factory needs its own line to be trusted.

- **CI for this repo.** A GitHub Actions workflow that runs `npm test` (which includes `evals check`) on every PR. There is no `.github/` folder today.
- **Verify the Claude Code adapter** against the real CLI. The README says it follows the documented flags but is unverified.
- **Evals for the coding side.** Today the 15 eval cases cover the analysis skills and the review. Add a seeded-bug case for the security pass (the bug-reproduction skill has one). The security pass itself is built (dependency audit, static analysis, dependency changes named for the reviewer), so this case would test the reviewer on a risky dependency. `evals run` stays a paid, asked-for step.

## Smaller items

1. **Local dashboard: the optional webview.** Decided 2026-11-22: chat stays in Copilot CLI, Claude Code or Cursor, and the servers keep the state. The read-only inbox and task list shipped, and everything else shipped ([docs/dashboard.md](docs/dashboard.md)). Left: embed as a VS Code or Cursor webview panel (later, optional). Not building: embedded chat, session management, quota tracking, multi-device sync, mobile. Revisit if people want to run it without those tools or share it with a team that does not use them. Sketch: [docs/dashboard-design.md](docs/dashboard-design.md).

2. **Hooks inside the worker session.** Workflow hooks shipped ([docs/hooks.md](docs/hooks.md)). What is left is hooks inside the AI session itself (for example "run the formatter after every edit"). Claude Code can take them in the `--settings` file this tool already writes per dispatch (`PreToolUse`, `PostToolUse`, `Stop`). Copilot and Cursor read hook files this tool never edits, so they would be reported as `not_enforced`. Check each CLI's hook format first. Not worth building until a workflow hook proves too coarse.

3. **Team use.** Built for one user first. Shared state, an audit log and permissions come only when more than one person works from the same tasks. Today the shared layer is Confluence and Jira (waves 2 and 3), `shared_dir` for policy and learnings, and each person's private task store. Revisit the "approve, then write" split for Atlassian (decision 11) at the same time.

4. **Bug intake from an error tracker.** The bug-fix workflow is built. What is left: a Sentry or Datadog MCP server read through the agent, so a production error becomes a bug task with its stack trace (reported to us like CI, never a token in our servers). The production gate of a hotfix comes with deploy, item 7.

## Not building

An embedded chat, our own CI or CD system, merging a PR, a vulnerability scanner of our own, document version tracking, automatic background sync, a shared database for task state.
