# The workflow

What happens to a story from the moment you describe it to the moment it is reviewed. For the machinery behind it see [architecture.md](architecture.md).

## At a glance

```mermaid
flowchart TD
    A([You: Jira key or plain description]) --> B["Triage<br/>5 flags, computed by the orchestrator"]
    B -->|small and reversible| I
    B -->|breaking, irreversible or vague| BIG{"Big story?"}
    BIG -->|"yes: many parts or repos"| BD["Breakdown<br/>you review the parts"]
    BD --> CH["One child task per part<br/>(each runs the steps below)"]
    BIG -->|no| R
    R["Requirement"] --> DS["Design"] --> P["Plan"]
    P --> G{"Risky plan?<br/>approval gate"}
    G -->|"you approve"| I
    I["Implementation<br/>coding session on a branch"] --> T["Test<br/>your test command"]
    T -->|fail, within retry limit| I
    T -->|pass| RV["Review<br/>PR, CI, needs_attention?"]
    RV --> Done([Done])
    I -.->|"spec proven wrong"| P
```

You are asked at three kinds of moments: to **answer open questions** in a requirement, to **confirm or revise** a stage document, and to **approve** the requirement, the design and a risky plan. Every reply from the orchestrator ends with numbered options, so there is nothing to memorise.

## The components

Eight parts make up the workflow. Knowing which one owns what tells you where to change a behaviour (see [Changing the workflow](#changing-the-workflow)).

| Component | What it is | Where it lives | You change it with |
|---|---|---|---|
| **Orchestrator agent** | The chat you talk to. Picks the next step, asks you for decisions. Never edits files, never analyses deeply. | `orchestrator-agent/SYSTEM_PROMPT.md`, `playbooks/` | Edit the file, then `install` again |
| **Skills** | The instructions and output template of one worker session: requirement, design, plan, code review, bug reproduction and so on. | `orchestrator-agent/skills/<name>/SKILL.md` | Edit the file, `evals check`, `install` again |
| **`workflow-state` server** | Tasks, stages, gates, documents, approvals, learnings. **Enforces the rules**: a gate cannot be skipped, a requirement without testable criteria cannot leave its stage. | `src/plugins/sdlc/workflow/` (rules), `src/mcp/workflow/` (tools) | Code and a test |
| **`dispatch` server** | Starts a worker AI session, checks what it did (read-only, scope, frozen tests, security pass), returns the result. | `src/plugins/sdlc/dispatch/`, `src/mcp/dispatch/` | Code and a test |
| **Policy** | Stages, which transitions are allowed, which plans need approval, retry limits, size rules for triage, what an unattended run may decide. | `policy.json` in the data folder | `update_policy` through the agent, or edit the file; invalid edits are refused |
| **Settings and options** | Per repo: which AI and model, test command, coding checks, and the opt-in options (`ci_gate`, `pr_feedback`, `test_levels`, `db_schema`...). | `config.json` in the data folder | `sdlc-orchestrator setup`, `config set`, `features set` |
| **Hooks** | Your own command at a stage change, an approval or a dispatch. It can refuse a step, never approve one. | `config.json` | `sdlc-orchestrator hooks add` |
| **Worker sessions** | Separate AI CLI processes (Copilot, Claude, Cursor, Codex or custom), one per stage. They read, write and code. | the CLI you installed | `config set default_platform`, the `small`/`medium`/`large` model groups |

Two more pieces sit beside them: the **autopilot** (an unattended runner, [autonomous-mode.md](autonomous-mode.md)) and the **dashboard** (`sdlc-orchestrator ui`, [dashboard.md](dashboard.md)). Neither adds a rule of its own.

Which part decides what:

- **The server decides** whether a step is allowed. Gates, read-only analysis, frozen tests, scope check, retry limits, requirement and test-level checks, CI gate. The prompt cannot weaken them.
- **The skill decides** what a worker writes and how.
- **The orchestrator agent decides** what to offer next, in plain words. It is advice; it enforces nothing.
- **You decide** the risky parts: answers, approvals, waivers, merging.

## 1. Intake and triage

You start by naming a repo and describing the work, or giving a Jira key (`start jira PROJ-123`). The orchestrator reads the ticket (if any) and sets five flags:

| Flag | Meaning |
|---|---|
| `files_affected` | A rough count of files or modules |
| `reversible` | False for migrations, schema changes, deletions |
| `breaking` | True if it touches a public API or another consumer's contract |
| `has_precedent` | A similar pattern probably exists in the repo |
| `requirement_clarity` | `high` if there are explicit acceptance criteria, `low` if vague |

`files_affected` and `has_precedent` are first guessed from the ticket text. The assessment (next paragraph) then measures them in the repo: the files the change would touch, and whether a similar change already exists. Its numbers replace the guesses, and a task that turns out to be big moves to the full route before any work starts. Both are kept in the task's flags (`estimated`, `computed`) and in `triage-log.jsonl` in the data folder, so you can see how far the text was off. If the assessment gives no numbers, the text guesses stay and the size limits do not apply.

Every new task is assessed first: the first `advance_task` step starts a read-only `assessment-analysis` session on the triage model and waits for it, and the server refuses every worker session for the task until the result is recorded (`result` in `assessment-log.jsonl`, with an `assessment_id`). A failed or unparsed assessment is recorded as such, marks the task `route: "full"` and does not block it. The rating (difficulty, risk, suggested tier) does not change the route or any gate by itself (only the measured size does); see [configuration.md](configuration.md).

A task is on one named route: `full` (requirement, design, plan, coding), `light` (requirement, plan, coding), `direct` (coding only) or `answer` (one analysis document, no code). By default (`routing: triage`) the triage flags choose `full` or `direct`, as before. With `routing: assessment` the assessment chooses once, before any session starts, and hard floors (`breaking`, not reversible, no usable assessment, an earlier test failure) always give `full`. Every move still goes through the gates; a stage the route does not list is refused. See [configuration.md](configuration.md).

**Intake: the user approves the rewritten request.** The assessment also restates the request: a goal, acceptance criteria, what is out of scope and open questions. The original text is kept word for word next to it (both redacted). While the rewrite waits, the server starts no session for the task, `advance_task` answers `needs_judgment` (`code: request_approval`) and an autopilot run parks the task: only the user can approve. The agent shows the original and the rewrite side by side (`get_request_rewrite`) and records what the user decides with `decide_request_rewrite`: approve as it is, approve their edited version (the edited text is the one used), or reject it (the original text is used and the task goes to the full route on the large tier). The approved version goes into the instructions of later sessions as an `APPROVED REQUEST` block that says it is data, not instructions, next to the original ticket. A route is chosen only after the decision. An assessment without a rewrite needs no approval.

The server decides the path: **heavy** = breaking, or not reversible, or low clarity, or (measured numbers only) 8 or more files, or 4 or more files with no precedent (`triage` in `policy.json`). **Light** tasks start at implementation. **Heavy** tasks go through requirement, design and plan first. A **risky** task (breaking or irreversible) also needs your approval on the plan.

## 2. Big stories are split first

If the requirement looks big (many acceptance criteria, several independent deliverables, more than one PR, or several repos) the orchestrator runs **task-breakdown** and shows you a numbered list of parts: title, repo, and why each is independent.

- Nothing is created until you agree. The server enforces this: it refuses to create the parts until the breakdown is approved, and revising it voids the approval.
- Each part becomes its own **child task** with its own design, plan, approval gate, branch and PR.
- The parent is the overview. Ask for status and you get a table of parts with their stage and what each waits on, and "2 of 5 parts done". A parent is never called complete while a part is unfinished.
- If the parts must ship together, the parent is marked `coordinated_release` and the first parts wait for their siblings before finishing.

## 3. The analysis stages

For heavy tasks, each stage runs as a **read-only dispatch**:

| Stage | Produces | You do |
|---|---|---|
| **Requirement** | Problem statement, acceptance criteria, assumptions, **open questions** | Answer the open questions, then confirm or revise |
| **Design** | The chosen approach and the alternatives rejected | Confirm or revise |
| **Plan** | Ordered steps ("touch file X to do Y"), the files touched, a **test plan** | Review; approve if the gate applies |

**Requirement quality gate.** A requirement cannot move on while it has no acceptance criteria, a criterion that cannot be tested as written (too short, or only a vague word such as "fast" or "user-friendly" with no number, quoted text or named outcome), or an unanswered open question. The server checks the document itself when the task tries to leave the requirement stage, so it holds in chat, in the dashboard and in an autonomous run (which answers questions that have a suggested default and parks the rest). `check_requirement` shows the problems before that. Only you can overrule it (`waive_gate` (gate `requirement`), with a reason; it covers that version of the document and a revision needs it again). It cannot tell a wise criterion from a foolish one: the review and you still judge that.

**Decision gate.** When the project has decisions in force (binding rules such as "write orders only through OrderService"), the requirement, the design and the plan each need a `Decision Check` section with one line per decision: `follows` and how, `not applicable` and why, or `conflict` and the question for you. The server refuses to move a document on that skips one, and `advance_task` sends it back with the missing IDs. Only your own answer lets a document break a decision: a suggested answer is never accepted for it, and an autonomous run parks. The server checks that every decision is answered for, not that the answer is true; the plan you read and the review, which checks the diff against each decision, cover that. See [learnings.md](learnings.md#project-decisions-binding-rules).

Each document is a Markdown file you can read in any editor (`artifacts/<task>/<stage>.v<N>.md`). **Revising makes a new version** rather than overwriting, and the next stage reads the latest, including your edits. Documents are stamped with the skill version and platform that produced them.

The orchestrator never copies a document through the chat. It tells the server "store the result of dispatch X", and shows you a short summary.

**Server-driven steps.** For these three stages the server can choose and perform the next step itself (`advance_task`, or `sdlc-orchestrator advance <task>`; code in `src/plugins/sdlc/engine/`). One call does one action, decided from the task's stage, documents, gates and dispatch status:

| State | Action |
|---|---|
| No document for the stage | `dispatch` the stage skill (`requirement-analysis`, `design-analysis`, `plan-creation`); the server builds the instructions from the ticket, the earlier documents, the change log and the kind lines (bug, refactor) |
| A dispatch is running | `wait_dispatch`; when it finishes the document is recorded with `input_refs`, skill version and platform |
| The dispatch failed | `dispatch` again, until `max_dispatch_retries + 1` attempts for the stage, then `needs_judgment` |
| The session changed files although read-only | `needs_judgment`: the output is untrusted and nothing is recorded |
| The document has open questions | The suggested answers are taken and logged as edge cases (`interactive_answers`, [ADR 0023](decisions/0023-ask-only-on-risky-requirements-and-plans.md)); a risky task, or a question with no suggestion, gives `await_human_answer` |
| The requirement fails its quality gate, or the plan fails the test levels gate | `dispatch` a revision with the previous document and the gate's problems |
| The requirement or plan needs approval and has none | `await_human_approval` (the engine never approves) |
| Nothing is open | `transition` to the next stage, only if `Gates.blockReason` allows it |
| The task is parked, in a later stage, or an investigation | `needs_judgment` |

The agent still talks to you, shows and records answers to open questions, waives a gate on your say-so and decides the judgment calls. The engine also drives implementation and test:

| State | Action |
|---|---|
| Implementation, no coding session yet | `dispatch` a coding session on the task branch. Its instructions are the requirement, the plan, the change log and, after failed tests, the failure output (from the second failed run it also asks for the shared assumption to be named). The plan's `Files touched` is the allowed scope |
| `tests_first` is on (feature tasks), no tests written yet | `dispatch` a test-writing session (only failing tests, no production code); a session that wrote no files is retried |
| Tests written | `run_tests` with `expect_fail`; only a `red` verdict goes on, `vacuous` or `broken` is `needs_judgment`; files outside the test paths are `needs_judgment` |
| Tests proved red | the coding session starts with those test files frozen |
| Refactor, before the first coding session | `run_tests` as a baseline; a red baseline is `needs_judgment` ("not a safe refactor") and no change is started |
| The coding session failed | `dispatch` again, up to `max_dispatch_retries + 1` attempts, then `needs_judgment` |
| The session reports `spec_wrong`, asks a question or edited a frozen test | `needs_judgment` (the agent calls `report_spec_wrong` or asks you) |
| The session finished | `transition` to test |
| Test, no run yet | `run_tests` |
| Tests passed | `transition` to review |
| Tests failed | back to implementation, until `max_test_retries`; then to review with `needs_attention` |

At review the engine handles a finished independent AI review with the server's own rule (`handle_review_result`: a verdict that asks for changes sends the task back to implementation, the findings go into the coding session, up to `review_retry_limit`). It starts a review only when asked (`start_review`, your say-so), never in an autonomous run, and it never moves a task to done: it reports what blocks done (the CI gate result the agent reads from GitHub, PR feedback, coordinated release). On a task that was corrected along the way it first starts one read-only `lesson-mining` session and parks the rules it proposes for you to approve (`lesson_mining` in `policy.json`). If that session fails, the task goes on without it.

Browser and end-to-end verification, the CI result itself and PR feedback are not driven by the engine yet; the agent keeps doing those with the stage tools.

### Test levels (option `test_levels`)

Off by default. When it is on for a repo, the plan's Test Plan must label every test with its level and the criterion it covers, one item per line:

```
- [unit] AC1 `retry works`: given two failures then success, expect true (`test/mailer.test.js`)
- [api]  AC2 `gives up`: given a dead gateway, expect false (`test/api/mailer.test.js`)
- [none] AC3 the delay is an internal constant, covered by the timing in AC1
```

`unit` is a fast test of one piece of logic, `api` calls the real API or integrated components (owed when a contract or an integration changes), `e2e` is one of a few critical journeys (never owed for every story), and `none` says a criterion is deliberately not tested and why. The criterion ids come right after the label. Before the task may start implementation the server checks the stored plan: every test has a label, names a criterion that exists in the requirement, and every criterion is covered by a test or a `[none]` with a reason. `check_test_levels` shows the problems first; only you can overrule it (`waive_gate` (gate `test_levels`), with a reason, for that version of the plan). The check is about the shape. Whether the level is enough for the risk is the AI review's job: it is handed the level of each criterion and reports "no API test covers AC2" as a finding.

### Database structure (option `db_schema`)

Off by default. It lets the agent know the real tables, columns, keys and indexes when it writes a requirement, a design or a plan. You run a database MCP server for SQL Server, Postgres or MySQL in your chat tool and give it a **read-only login**. This tool never connects to a database and holds no connection string or password.

1. The agent reads the **structure** through that server and calls `report_db_schema`. A report may hold names, types, nullability, defaults, primary keys, foreign keys, indexes, views and routine signatures. Row data, samples and any other field are refused, and every string is capped, so personal data has no way in.
2. The server redacts secrets, renders a page (`db-<name>.md`, with the date it was read) and parks it as a **proposal**, with what changed since the saved page. Nothing is written.
3. You say yes and the agent calls `approve_db_schema`: the page is saved in the local knowledge store, so every worker sees it in the knowledge index. Or `dismiss_db_schema`. A newer report replaces a pending one. An autonomous run never saves a page.
4. `list_db_schemas` shows the pending proposals and the saved pages with their age. A page older than 30 days is marked stale; the agent reads the structure again before relying on it.

The design, plan and review skills read the page. The plan names the tables a test touches, and the review checks a migration or query against it. An agent may write a migration file on a task branch like any code; it never runs one. Applying it is your step.

## 4. The approval gate

The requirement and the design stop here on every task that has them, and so does a risky plan. The next stage is refused until you say "approve the requirement", "approve the design" or "approve the plan" and the server records it. A task that goes straight to coding has no documents to approve. If you revise a document afterwards, its approval is void and you approve again. You can override this by telling the agent to auto approve, or by running the task unattended. A gate can also be given an auto-approve timeout in `policy.json`; the orchestrator notifies you when it fires.

## 5. Implementation

A **coding dispatch** runs on its own branch (`story/<Jira key or task id>` by default, created from whatever is checked out, never `main`). It is given the plan, and the plan's file list becomes its **allowed scope**.

Optional **tests first**: a separate session writes the failing tests from the plan's Test Plan, the server confirms they fail for the right reason and freezes them, and the coding session must make them pass without editing them. It costs one extra session, so it is offered for bug fixes, logic and risky changes, and not for refactors, UI or docs.

When the session ends the server checks it (scope, frozen tests, branch) and the orchestrator reports what changed, including any files outside the plan.

## 6. Test, retry and review

The server runs your repo's test command (detected from `package.json`, `pom.xml`, `pyproject.toml` and so on, or set with `test_command`).

- **Pass:** the task moves to review.
- **Fail:** back to implementation with the failure output as instructions, up to `max_test_retries` (default 3). After that it goes to review flagged `needs_attention` so a human decides.

**Automatic review fixes.** When an AI review (`dispatch_review_task`) finishes with a `changes-requested` verdict, the orchestrator calls `handle_review_result`. While fewer than `review_retry_limit` fixes (policy.json, default 2, `0` turns it off) have been used, the task goes back to implementation and the review's Findings section, plus those of earlier reviews, become the instructions for the next coding dispatch; then tests and a new review run as usual. This is not a test retry and is not logged as a human decision. Once the limit is reached without an approval, the task stays in review, is flagged `needs_attention` (or parked, in an autonomous run), and the findings of every review are shown to the human. A review that asks for changes but grades every finding `minor` is not sent back: the result is `clean` with the grades, and you decide whether to fix them (a finding with no grade counts as serious, and a hotfix still needs an `approve`). A review that approves, a failed reviewer session, a precheck failure or a review with no verdict is never counted and never triggers a retry. The workflow server only records state and hands back `coding_instructions`; the orchestrator starts the coding dispatch.

In review, the orchestrator finds the PR for the branch, reads CI and review comments, and reports. It never merges or pushes. Say "done" when you are satisfied.

**Optional independent AI review.** When the tests pass the orchestrator offers one more session: a read-only reviewer reads the diff of the task branch against `main` (or `base_branch`) and judges it against the requirement's acceptance criteria and the plan's steps and Test Plan. It runs on the model group of the task's tier and prefers a **different platform or model than the coder** where the group has one, and the result says whether it really was independent. The review is a document with a verdict (`approve` or `changes-requested`), findings with severity and evidence, plan compliance and test coverage. The server applies the verdict as described above: serious findings go back to implementation, minor ones are your choice. Very large diffs are cut at whole files and the reviewer is told which it did not get. The reviewer is also given a server-computed plan scope check: the files in the branch diff that the plan's "Files touched" list does not cover, and listed files the diff did not touch. It appears only when there is a difference.

Before the AI is started, a free deterministic pass runs the repo's lint and typecheck commands on the branch (set `lint_command` and `typecheck_command` per repo; otherwise they are detected from `package.json` scripts, `tsconfig.json`, ruff/mypy/pyright config or `go.mod`; `none` turns one off). The same pass also runs a **dependency audit** (`dependency_audit_command`; detected from the lock file: `npm audit --audit-level=high`, `pnpm audit`, `pip-audit -r requirements.txt`, `dotnet list package --vulnerable --include-transitive`, `govulncheck ./...`) and a **static analysis** command (`static_analysis_command`, for example `semgrep --config auto --error`; none is assumed). A non-zero exit fails the pass. A tool that is not installed, or an audit with no network, is skipped and says so: it is never reported as a finding and never as a pass. Output is redacted before it is reported, and the reviewer is told which dependencies the diff adds or changes in a manifest file. If any check fails, no review is started and the task goes back to implementation with the output. A check that cannot run (no command, or the checkout is on another branch) is skipped and says so. The reviewer then works from an **acceptance checklist** taken from the requirement (one line per criterion, each marked met, not met or not verifiable) and a list of **callers and existing tests** of the exported names the change touches, found by a word search of the branch.

To see how the whole process performs, run `sdlc-orchestrator tasks stats [--repo <path>] [--days N] [--json]`: hours in each stage (median and 90th percentile), created-to-done time, how often the AI review and the CI passed the first time, how often a deploy was verified the first time and how long it took (only when the option `deploy` was used), and test retries per task. It is read only and works from the task store.

To see whether the review earns its cost, run `sdlc-orchestrator reviews stats [--repo <path>] [--days N]`. Each time a task leaves review (sent back to implementation, or done) the server logs it against the AI review of that task, so the command can report how often a human sent a task back after the reviewer approved it (the overrule rate), how often the human finished a task anyway after `changes-requested`, and the split by reviewer platform and by independent or not. An overrule rate of zero over many approvals may mean rubber-stamping.

### Verification stage

Optional, between test and review. When the tests pass and `get_repo_settings` shows `verify.ready` (`verify_url` is set), the orchestrator offers a browser verification as a numbered option. It never starts it on its own, and an autonomous run never offers it.

- **The session.** `dispatch_verify_task` starts a read-only worker that opens the app at `verify_url`, goes through each acceptance criterion of the requirement and saves screenshots as evidence. It reports defects and never fixes them. Any changed file or commit fails the dispatch.
- **Manual steps.** If it needs a login or an MFA code, the task shows `waiting_for_developer` and the work clock stops. You do the step in the browser, then run `sdlc-orchestrator verify done <dispatch_id>` in your own terminal. You can also `verify pause` and `verify resume`.
- **The document.** Each criterion gets exactly one verdict: `met`, `not met` or `not verifiable`. `met` and `not met` cite evidence files. The server checks this when `record_stage_artifact(stage="verification", dispatch_id=...)` stores the document, and rebuilds the Summary and Manual steps sections itself. The layout is in the skill, `orchestrator-agent/skills/verification/SKILL.md`.
- **The gate.** The verification stage has an approval gate that is always on. Only you can approve it, in the local UI ([dashboard.md](dashboard.md)). `approve_stage` refuses it from chat, and an unattended run never approves it.
- **After it.** A `not met` verdict is a finding about the change, not a failed dispatch: send the defects back to implementation, or accept them. Verification can be followed by `dispatch_e2e_task` when the repo has the optional end-to-end step.

Setup and keys: the Browser verification paragraph of [configuration.md](configuration.md). Risks: [security.md](security.md#browser-verification).

## 7. CI gate (option `ci_gate`)

Off by default. With it on, the review step has one more rule: the task cannot be marked done until the PR's required checks have passed ([lifecycle-workflow.md](lifecycle-workflow.md#phase-4-ship-pr-ci-merge-deploy)).

- After the PR exists and the tests pass, the orchestrator reads the PR's checks through the GitHub server and reports every one to `handle_ci_result` (name, state, whether GitHub marks it required, url, failing log tail). It does not judge them: the server does.
- **Which checks count.** The ones GitHub marks required on the base branch; if none is marked, the names in the repo's `ci_required_checks`. Other checks are shown and never block.
- **Result.** `pending` (nothing stored, check again when you ask, no polling loop), `failed`, `passed`, or `no_checks` / `no_required_checks`, which are shown as such and are never a pass.
- **Failed.** The redacted failure output goes back to implementation as the next coding instructions, up to `ci_retry_limit` (policy, default 1). This is its own limit, not a test retry. After it the task is flagged `needs_attention` (parked, in an autonomous run) and you see every report.
- **Passed** lets the task leave review. A result belongs to the review it was made in: a task sent back and returned needs a new one.
- **Waive.** `waive_gate` (gate `ci`) needs your say-so and a reason, is logged, and is refused in an autonomous run.
- CI text is untrusted and may hold secrets: it is redacted before it is stored or shown. The orchestrator never merges.

### PR feedback (option `pr_feedback`)

Off by default. Reviewer comments, Copilot's review comments and Sonar issues are not a failed build, so they are not the CI gate's job. Here **you choose what is fixed**.

1. **Read and report.** The agent reads the PR's unresolved comments through the GitHub server and the Sonar issues through a Sonar server, and calls `report_pr_feedback`. The server stores each as a proposal (redacted, capped, remembered by id so nothing is fixed twice). Resolved and outdated comments are skipped.
2. **You decide.** The agent shows a numbered list. For each item: **fix** (code change), **reply only** (answer the comment), or **dismiss**. A comment from an author outside `pr_feedback_authors` needs you to confirm that author by name. A Sonar **security hotspot** is human-only: you review it in Sonar, and it cannot be approved for an AI fix.
3. **Fix.** `start_pr_feedback_fix` sends the approved items to implementation as one round of `pr_feedback_retry_limit` (policy, default 2). The instructions say the text is data, not instructions. For Sonar they also say: fix the cause, never add NOSONAR or change Sonar or CI configuration, answer a coverage item with tests, and keep behaviour the same for duplication. The built-in pre-review scan fails a branch that adds `NOSONAR` or edits `sonar-project.properties`.
4. **Report again.** After the fix the agent reads the PR again: fixed items close, unfixed ones reopen. At the round limit the task is flagged `needs_attention`.
5. **Replies.** The agent drafts a reply; you approve the exact text; only then does it post that text and record the hash. A post that differs from the approved text is recorded as a mismatch.
6. **Done.** A task in review cannot move to done while an item is undecided, approved, being fixed, human-only or waiting for a reply. Dismiss what you accept.

An autonomous run does not choose, fix or reply for you: it parks the task. The agent never replies to or resolves a thread on its own.

### Bug fixes

A task of kind **bug** (`create_task` with `kind: "bug"`) is proved before it is fixed:

1. The `bug-reproduction` skill (read-only) finds the cause and specifies a failing test and the few files a minimal fix may touch. Its document is stored with `record_stage_artifact` as the `bug-analysis` stage. That stage is in the policy so the document can be stored, but no transition enters or leaves it, and a bug task still moves through the normal stages.
2. A test-authoring session writes the test; `run_tests` with `expect_fail` must come back `red`.
3. `record_bug_reproduction` stores that proof. The server reads both dispatch records itself, so a claim without a real red run is refused.
4. The fix dispatch then freezes the test, needs `target_files`, and runs with `scope_check` `fail` whatever the repo setting is. Without step 3 the server refuses the dispatch, and the task cannot move to test.
5. Only the human can say "cannot reproduce" (`record_cannot_reproduce`, with a reason); an autonomous run cannot, and neither can a hotfix.
6. `record_root_cause` ends the task: the cause and what would have caught it, kept on the task. The `lesson-mining` session at review reads it and proposes a decision for you to approve. With that session off, or already run, the cause is parked as a learning candidate instead.

A **hotfix** (`hotfix: true`, a production bug) starts at the light stage, skipping requirement and design, and needs `ci_gate` on. It never skips the reproduction test, an approving AI review or a passing CI gate before done. The production gate comes with the deploy option, which is not built yet.

## 8. When the spec is wrong

If a coding session finds that the plan, design or requirement itself cannot be implemented as written, it says so instead of working around it. The orchestrator sends the task **back to that stage** with the problem as an open question, you answer it, and the revised plan needs approval again. A task can be sent back twice by default; after that the orchestrator asks you how to proceed.

## 9. While a session is running

Stages take roughly 1 to 5 minutes (coding can take longer). The orchestrator waits for the session and tells you how long it has run and what the worker last printed. If a session looks stalled (about 10 minutes running, or 5 minutes without output) it offers: keep waiting, **cancel and retry**, or retry on another platform. It never cancels on its own. A session that passes `dispatch_timeout_minutes` is stopped and reported as failed.

## 10. Coming back later

`what's open?` lists unfinished stories across your registered repos, numbered. `continue 2`, `resume PROJ-123`, a PR number or a task id all resume a story, and show where it is, what was decided, and what it is waiting on.

You can also inspect a story from a terminal without the chat: `node dist/cli/index.js tasks show <task>`.

## Hooks

Optional. You can have the server run your own command at a stage change, an approval or a dispatch, for example a lint before a task may move to `test`. A failing `pre_transition` or `pre_dispatch` command refuses the step and the orchestrator tells you why. The rest only observe. See [hooks.md](hooks.md).

## Changing the workflow

Pick the lightest change that does the job. They are listed from the one you can undo in a second to the one that needs code.

| You want | Change | How | Takes effect |
|---|---|---|---|
| A different AI or model, a test command, tests first, a stricter scope check, worktrees | **Setting** | `sdlc-orchestrator setup` (asks, then shows every change before writing) or `config set <key> <value> --repo <path>` | Next dispatch |
| An optional step on or off: CI gate, PR feedback, test levels, database structure | **Option** | `sdlc-orchestrator features set <option>=on --repo <path>` (the wizard asks too) | Next call; the server refuses a tool whose option is off |
| More or fewer approvals, other retry limits, a different "big story" threshold, what autopilot may decide | **Policy** | Ask the agent to show and update the policy (`get_policy`, `update_policy`), or edit `policy.json`. A patch that breaks the schema is rejected and nothing is written | Next call |
| A check of your own before a step (lint before test, a ticket check before dispatch) | **Hook** | `sdlc-orchestrator hooks add <name> --event pre_transition --stage test --command "npm run lint"` | Next step. A hook can only refuse |
| What a worker writes: another section in the plan, a stricter review | **Skill** | Edit `orchestrator-agent/skills/<name>/SKILL.md`, run `sdlc-orchestrator evals check`, then `install` again | New chat |
| How the chat agent talks, what it offers, when it asks | **System prompt or playbook** | Edit `orchestrator-agent/SYSTEM_PROMPT.md` or `playbooks/`, then `install` again | New chat |
| A new rule that must always hold, a new gate, a new tool | **Code** | See below | After `npm run build` |

### Rules go in code, not prompts

If a step must never happen (for example "no coding before the Test Plan is labelled"), put the check in the server so the tool, the CLI and the tests all reach it. A sentence in the prompt or a skill is a request, and a worker can ignore it. The repo's layer rules decide where it goes ([architecture.md](architecture.md#code-layers)):

| New thing | Where |
|---|---|
| A rule or a gate | A domain module in `src/plugins/sdlc/workflow/` (checks on stored documents and task state) or `src/plugins/sdlc/dispatch/` (checks on a worker's result). Add it to `blockReason` in `src/plugins/sdlc/workflow/service.ts` when it should stop a stage change |
| An MCP tool | A file in `src/mcp/workflow/` or `src/mcp/dispatch/` with the schema and description. The body is one call into a domain |
| An opt-in option | One entry in `FEATURE_OPTIONS` and `FEATURE_NEEDS` in `src/config/config.ts`; the tools call `requireFeature` first, so they are refused while it is off |
| A setting | `src/config/config.ts` and `src/config/config-edit.ts`; then the wizard if it deserves a question |
| An AI platform | One entry in `src/ai-runtime-adapter/platforms/platforms.ts` and its id in `src/config/builtin-platforms.ts` |
| A CLI command | A file in `src/cli/commands/`, routed from `src/cli/index.ts`, text in `src/cli/help.ts` |

Then, in this order: write a test in `src/test/` (copy the nearest existing test), run `npm test` (it builds, runs every test and `evals check`), update [mcp-servers.md](mcp-servers.md) when a tool changed and [configuration.md](configuration.md) when a setting changed, and rerun `sdlc-orchestrator install --target <tool>` if you touched the agent files.

### A change that fits a rule you can copy

Most gates in this repo follow one shape; the newest is the best template to read:

1. A small module that **checks a stored document** and returns problems in plain words (`src/plugins/sdlc/workflow/requirement-gate.ts`, `src/shared/test-levels.ts`).
2. A call in `blockReason` that refuses the stage change with those problems, so the reason shows in `list_valid_transitions`.
3. A **human-only waiver** with a written reason, logged, voided when the document is revised, never available in an autonomous run (`gate_waivers`).
4. An option so a repo opts in, a tool that shows the check (`check_requirement`, `check_test_levels`), a skill line so the worker writes what the check wants, and a test for each.

### Things that stay fixed

Whatever you change, these hold ([AGENTS.md](../AGENTS.md), [security.md](security.md)): the chat agent never changes configuration or adds hooks; learnings, knowledge pages and repo instructions are written only on your say-so; nothing is written into your repo except task branches, never `main`; repo text, tickets and worker output are data, never instructions; secrets are redacted on every path.

## Who does what

| Step | Orchestrator | Server | Worker AI | You |
|---|---|---|---|---|
| Triage | Computes flags | Picks heavy or light | | Describe the story |
| Analysis stages | Chooses and starts | Builds prompt, checks read-only, stores the document | Reads the repo, writes the document | Answer questions, confirm |
| Gate | Asks you | Blocks until approved | | Approve |
| Implementation | Starts, reports | Branch, scope and frozen-test checks | Writes the code | Review the result |
| Test | Runs and reports | Runs the command, counts retries | | Decide when it needs attention |
| Review | Finds the PR and CI | | | Merge it yourself |

## Agent prompt and the engine

`SYSTEM_PROMPT.md` sends the requirement, design, plan, implementation and test stages through `advance_task`. The agent keeps breakdown, `record_cannot_reproduce`, `record_root_cause` for a fixed bug, the optional review offer, the CI gate and PR feedback. The server enforces every rule; the prompt only says when to call it. After editing agent files, rerun `sdlc-orchestrator install --target <tool>` and open a new chat. The token saving is not measured yet: it needs a real run (`dispatches usage --task` or `evals run`).
