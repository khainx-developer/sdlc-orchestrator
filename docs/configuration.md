# Configuration

Reference for every file and setting. New here? The [README](../README.md#configure-a-repo) has the short version: what a repo needs, the common settings and how to check them. Use this page when you need the detail.

The least a repo needs: it is registered (`repos add`), every kind of work resolves to a platform **and a model** (a session with no model is refused, see `require_model` below), and a test command. `sdlc-orchestrator model show --repo <path>` shows what each kind of work will use.

Everything lives in `~/.ai-sdlc-orchestrator/` (override with `SDLC_DATA_DIR`):

| File | Contents |
|---|---|
| `config.json` | Which AI platform and model do the work, per repo overrides, registered repos, custom platforms (example: `config/config.example.json`) |
| `policy.json` | Stages, approval gates (with optional auto-approve timeout), retry limits, and `triage` (`heavy_files_affected` 8, `heavy_no_precedent_files` 4: size limits applied to the files and precedent the assessment measured from the repo, never to text guesses). Invalid edits are rejected |
| `workflow.db` | Tasks, history, approvals, and each stage document's metadata and search index (SQLite). The documents themselves are not stored here |
| `artifacts/<task_id>/<stage>.v<N>.md` | The stage documents (requirement, design, plan...) as Markdown, one file per revision. Open and review them in any editor; the next stage reads the file, so your edits count. Databases from older versions are migrated to files automatically on first start |
| `learnings/` | One markdown file per repo plus `_global.md`: durable notes about ticketing quirks, team habits and how requests are phrased. Injected into every dispatch. Hand-editable; max 20 notes per file. Name a repo's file with `projects.<root>.slug` in `config.json`, else `<folder>-<hash>` |
| `decisions/` | One JSON file per repo or workspace plus `_global.json`: the binding project decisions, in force and retired. Written by `record_decision` and `retire_decision`; max 30 in force per file. A file that cannot be read stops the session or the move with an error, so a rule is never dropped silently. Same file names as `learnings/` |
| `dispatches/` | One folder per worker session: the prompt sent, raw output, status. Finished ones older than `dispatch_retention_days` (default 14, `0` keeps all) are deleted when the dispatch server starts; running ones never are. Stage documents are not affected (they live in `artifacts/`) |
| `backups/` | Daily copy of `workflow.db`, `learnings/`, `decisions/` and `artifacts/`, newest 14 kept |
| `evidence/<task_id>/<dispatch_id>/` | Screenshots and traces a verify session saved as evidence. Binary files; they are not redacted |
| `verify-profiles/<repo>/` | The saved browser profile of a repo for verify sessions. It may hold the developer's logins. The server creates the folder and never reads it. Delete it with `sdlc-orchestrator verify profile clear --repo <path>` |

## One file, two readers

`config.json` is still one file, and every old file loads as it is. In code it has two readers:

| Reader | Keys |
|---|---|
| Core (`src/ai-factory-core/config/`) | `default_platform`, `platforms`, `model_groups`, `dispatch_timeout_minutes`, `dispatch_retention_days`, `max_concurrent`, `container`, `restrictions`, `require_model`, and in a repo entry `model`, `restrictions`, `require_model` |
| SDLC plugin (`src/config/config.ts`) | everything else: `projects` and its repo settings, branches, tickets, CI, the per-task `budget`, model groups, hooks, features, `autopilot`, `shared_dir` |

The plugin reader returns the Core keys too, so the `get_config` tool and the `config` and `model` CLI commands show the same data as before. Core ignores keys it does not own, so a new plugin key never reaches it. The per-task `budget` stays with the plugin because it counts per task; Core only gets a cost limit on a request.

## Two stories from different branches

Every task has a `base_branch`: the branch its work starts from and is reviewed against. You normally do not set it. Check out the branch you want, open the chat and say "start story A": the task records what is checked out (`dev`). Later switch to `release` and say "start story B": that one records `release`. To say it in words instead, "start story B based on `release`". If you left the checkout on a story branch, the next story takes that story's base, never the story branch itself. The orchestrator tells you which base it picked, and "base it on X" changes it before work starts.

Stories share the repo checkout, so only one can have a coding session running at a time. The server refuses to start a second story's coding session until the first finishes, because switching branches under a running session would break it. While a session runs, leave the checkout alone. Stories with different bases cannot conflict until you merge both into one branch; the file-overlap check tells you when two stories touch the same files and whether their bases match. To run stories in parallel, turn on a worktree per task for that repo (off by default):

```json
{ "projects": { "D:/work/ProjectA": { "worktree": true, "worktree_setup": "npm ci" } } }
```

Each task then codes in its own git worktree under the data folder (`worktrees/<repo>/<task>`), on the task's branch, so the main checkout is never switched and stories do not block each other. A new task branch starts from the task's base branch (`set_task_base` / `base_branch`), else from the branch currently checked out in the main repo; an existing branch is checked out as it is. A task's retries reuse its worktree; only one session per task runs at a time. `run_tests` runs there too. `worktree_setup` is an optional command run once in a new worktree, because ignored files such as `node_modules` are not part of it. When a story is merged or dropped, `remove_worktree` deletes the folder (the branch stays); it refuses while a session runs or work is uncommitted unless `force=true`. Cost: every worktree is a full working copy, so a very large repo needs that much disk per story. Not available for workspaces with `child_repos`; set it on each child repo's own entry instead.

**Sparse worktrees (large repos).** With `worktree` on, also set `worktree_sparse` (default off) so each new worktree is created without a full checkout and only the folders a story needs are checked out:

```json
{ "projects": { "D:/work/BigRepo": { "worktree": true, "worktree_sparse": true, "worktree_sparse_paths": ["libs/shared", "config"] } } }
```

The checkout is `worktree_sparse_paths` (always included) plus the folders of the plan's `target_files` (or `test_paths` for a test-authoring session); a file maps to its folder and a glob to the folder before its first wildcard. It uses git's cone mode, so files at the repo root are always present. A later session of the same task adds its own folders to the existing worktree. If a coding session creates files outside the checked-out set, the checkout is widened to include their folders instead of failing the session: the files are still listed as `scope_violation`, but only as a warning even when `scope_check` is `fail`, and the dispatch result shows `sparse_widened`. Limits: needs git 2.25 or newer; an existing tracked file outside the set is not on disk, so a session cannot edit it until the folder is added (put such folders in `worktree_sparse_paths` or the plan's files); `worktree_setup` and tests run in the sparse worktree, so make sure the folders they need are in the set. Set it with `config set worktree_sparse true --repo <path>` and `config set worktree_sparse_paths "libs/shared,config" --repo <path>`.

**Branch names.** Coding work always runs on its own branch, created automatically from whatever is checked out. The default name is `story/<Jira key, issue-<number> or task id>` (the installer writes it to `config.json` as `branch_pattern`; it never overwrites one you set). To follow your team's convention, run `node dist/cli/index.js branch set "feature/{key}" --repo <path>` (it validates the pattern and shows an example name), or set `branch_pattern` globally or per repo in `config.json` yourself:
```json
{
  "branch_pattern": "story/{key}",
  "projects": { "D:/work/ProjectA": { "branch_pattern": "feature/{key}" } }
}
```
Placeholders: `{key}` (Jira key, `issue-<number>` for a GitHub issue, or the task id when there is none), `{jira_key}` (same fallback), `{task_id}`. The per-repo value wins. A pattern must contain a placeholder and may not produce `main`/`master`; an invalid one is reported on the task and blocks coding dispatch rather than creating a wrong branch.

**Workspace root that is not a git repo.** If the folder you register is a plain directory whose children are the git repos, list them in `config.json`:
```json
{ "projects": { "D:/work/Platform": { "child_repos": ["api", "web"], "test_command": "npm test" } } }
```
Branches are created in the child repos, never in the root, by giving each repo its own task: the orchestrator runs analysis at the workspace root (read-only, covering every child and their instruction files), then splits implementation into one child task per repo, each with `project_root` set to that child's path. A child task is an ordinary single-repo task with its own branch, dispatch, tests and PR, and it inherits the workspace's `platform`, `model`, `branch_pattern` and `test_command` unless the child has its own `projects` entry. `dispatch_coding_task` and `run_tests` on the workspace root itself are refused with a message listing the children. Without `child_repos` nothing changes.

**Repo instructions per platform.** Copilot, Claude and Cursor load a repo's own instructions, rules, agents and skills themselves, so dispatch injects nothing for them. A custom (generic) platform gets the injection unless its entry sets `"loads_repo_instructions": true`.

**Limit sessions per platform.** By default every request starts a worker session at once. To cap a platform, set `platforms.<id>.max_concurrent` (for example `config set platforms.claude.max_concurrent 2`), or `max_concurrent` for every platform that sets none. When a platform is full, the next request is accepted and shown as `queued` (the dispatch stays `in-flight` for the agent), and it starts when a place frees up, oldest first. Nothing is prepared for it while it waits. `cancel_dispatch` ends a queued request without starting anything. A request can carry `limits.queueTimeoutMs`: if no place frees up in that time it fails. The queue is in memory: if the server restarts, queued requests are marked failed ("lost while queued") and must be dispatched again. The limit is per platform, not per model, and it is separate from the one-coding-session-per-checkout rule below.

**Run a platform in a container.** By default a worker CLI runs on your machine, and that is the supported way for now: the container runtime is off unless you set `platforms.<id>.runtime`, and the Claude, Copilot and Cursor CLIs have not been tried inside a container yet (only the mounts, the path mapping and the refusals are tested, against a fake engine and a plain Node image). To run one in a Docker container, build an image that holds the CLI and set `container.image`, then `platforms.<id>.runtime` to `container` (for example `config set container.image my-worker-image`, then `config set platforms.claude.runtime container`). Other settings, all global: `container.engine` (default `docker`; only Docker is tested), `container.network` (the engine's default network when unset; the CLI must reach its AI service), `container.memory_mb`, `container.cpus` and `container.env`. The worker sees only the folders it is given, at the same paths as on the host: the work folder (read-only unless the session may write), the read folders and the dispatch folder (both read-only). Credentials are not mounted: only the variables listed in `container.env` are passed in, by name, so use an API key and not a CLI login. Your Claude, Copilot or Cursor login folder is not available inside the container. A run is refused, and nothing starts, when the engine is not installed (there is no fallback to local), the working folder is outside the given folders, a folder does not exist, or is the filesystem root or holds your home folder. On a Windows host (Docker Desktop with Linux containers) each folder is mounted under `/mnt/<drive>/...` (for example `C:\work\my-api` becomes `/mnt/c/work/my-api`), and the runtime rewrites those host paths in the worker's arguments and prompt. A host path inside a longer name, or any other host path, is left as it is. The CLI is started by its plain name from the image, never from the path found on your machine. [examples/worker.Dockerfile](examples/worker.Dockerfile) is a starting point for an image with the Claude, Copilot and Cursor CLIs. The platform's restriction rules still apply inside the container; the container adds its own limit on top, which `meta.json` lists as `runtime_enforcement`. The verify session and the test command always run on your machine. A container left running after a server crash is not cleaned up; stop it with `docker ps` and `docker kill`.

**Model per repo.** The model is normally set per platform (`platforms.<id>.model`), so every repo using that platform shares it. To give one repo its own, use `model set` (see [cli.md](cli.md)) or `projects.<root>.model` in `config.json`. Precedence: a model named on a single dispatch, then the repo's `model`, then the platform's `model`, then the CLI's own default. The name must be valid for that repo's AI CLI; a repo whose analysis and coding run on different platforms should keep using the per-platform setting.

**Model tiers: the workflow picks the model.** No kind of work is tied to a platform or model. Define three model groups named `small`, `medium` and `large` (below). A small model assesses every task first; code then picks the tier for each worker session from that assessment (see Assessment and Tiers further down), and the session runs on that tier's group. The earlier per-role settings (`<role>.platform`, `<role>.model`, `<role>.model_group`, the flat `analysis_model` and `coding_platform` style keys, `review_platform` and `retry_model`) are gone; `config set` refuses them, and an old config file that still has them has them ignored. A retry after failed tests now runs on `large` by the floors, which replaces `retry_model`.

The model that a session starts with is the first of: the `platform` and `model` named on the dispatch call, the group of the task's tier, the repo's `model`, the platform's model (`platforms.<id>.model`), then the AI CLI's own default (which `require_model` refuses). `default_platform` is the platform when none is named and no group applies.

### Model groups: the small, medium and large tiers

A group lists the same kind of model on one or more platforms (for example Claude Code, Cursor and Copilot). The three groups named `small`, `medium` and `large` are the tiers; a group with any other name is not used by sessions. The members are tried in order:

```json
"model_groups": {
  "small": [
    { "platform": "claude",  "model": "haiku" },
    { "platform": "cursor",  "model": "claude-4.5-haiku" },
    { "platform": "copilot", "model": "claude-haiku-4.5" }
  ],
  "medium": [ { "platform": "claude", "model": "sonnet" } ],
  "large":  [ { "platform": "claude", "model": "opus" } ]
}
```

- Define with `groups add <name> <platform>[:<model>]...` (a member without a model uses the platform's own). A group name cannot be a platform id. List and remove with `groups list` and `groups remove`; 
- **Order.** By default a group is a `sequence`: every dispatch starts at the first member and moves on only when a member hits a limit. With `groups add <name> ... --rotate` the group is written as `{ "strategy": "rotate", "members": [...] }` and each new dispatch starts at the next member (first, second, third, first again...), then falls through the rest in order on a limit. That spreads load across platforms, but the same task can run on a different platform each time. The position is kept in `group-cursors.json` in the data folder; a call that names its own `platform` or `model` does not move it, and a group of one keeps no state. For the review the independence order still comes first.
- A tier with no group falls back to the nearest defined one, the stronger first (a missing `medium` uses `large`, then `small`). With no group at all, a session runs on the default platform and the repo model. A `platform` or `model` named on a single dispatch call skips the group. `get_repo_settings` shows `model_tiers` and `tiers_without_model`.
- Nothing is checked before a session starts: the first member runs. If it fails with a usage or rate-limit message (nonzero exit and a limit phrase in its last output; extend the phrases per platform with `platforms.<id>.limit_patterns`, a list of regular expressions), the server starts a new dispatch on the next member with the same request. `get_dispatch_result` on the original id follows to the newest one and lists the members that hit a limit in `rotated_from`. Each member is tried once; if all hit a limit the last dispatch fails with `rate_limited`.
- Review: the reviewer is the first member that is independent of the coder (a different platform, or a different model on the same platform); a member that is not independent is used only when no member is. A limit rotates only among members of the same independence, so what the review reports about independence stays true.
- Analysis sessions are always rotated. A coding, test-authoring or e2e session is rotated only when it changed no file before the limit; otherwise it fails with `rate_limited` and `rotation_skipped`, so the next member never builds on partial work, and the human decides.
- A rotated dispatch runs under the next member's platform rules: for example Cursor does not enforce read-only analysis or deny rules (the dispatch result's `restrictions.not_enforced` says so). Keep such a member out of a group when that matters. No cooldown is remembered: each new dispatch starts again from the first member.

**Knowing which model ran.** Every dispatch result has `model` and `model_source`: where the model came from (`named on the call`, `model group '<name>'`, `repo model`, `platforms.<id>.model`) or `CLI default`, which means none was set and the AI CLI chose its own. `get_repo_settings` lists `tiers_without_model`, the tiers that have no group, and `model show` marks them `NO MODEL SET`. A CLI default can change with the user's own CLI settings, so the agent tells the human before dispatching for such a role.

**`require_model`.** On by default: a worker session that resolves to no model is refused, with a message saying how to set one, so nothing ever runs on the AI CLI's own default model. `config set require_model false` (global, or per repo with `--repo`; a repo's value wins) allows the CLI default again. A group member written without a model (`cursor` alone) counts as no model. A custom platform with its own `platforms.<id>.model` counts as having one.

**Independent review.** After the tests pass, the orchestrator can offer one extra read-only session that reviews the task branch's diff against `main` (or `base_branch`) and judges it against the requirement and plan: see [workflow.md](workflow.md). It runs on the model group of the task's tier (ADR 0016); naming a platform or model on the call overrides it. It says whether it really was independent of the coder (a different platform or model), so set a different `review.platform` or `review.model` when you want a real second opinion. To choose the reviewer yourself:
A repo-wide `model` is not passed to a reviewer on another platform, because that model name may not exist there; pass `model` on the call to set one. The review is advice, a document with a verdict and findings, and it never changes the task.

**Forbidden C# shapes (built in, no repo changes needed).** Before an independent review starts, next to lint and typecheck, the orchestrator scans the C# lines the task branch added (`git diff base...branch`, added lines only, so existing code never fails) for patterns that are wrong in any code base: `throw ex;`, `async void`, blocking on a Task (`.Result`, `.Wait()`, `.GetAwaiter().GetResult()`), an empty `catch`, string-built SQL, hard-coded secrets and a `TODO` without a ticket id. Generated files (`*.Designer.cs`, `*.g.cs`, `Migrations/`, `Configurations/`) are skipped, and a line with `// allow-forbidden: <reason>` is exempt. It needs no command and works in non-SDK .NET Framework projects where analyzers are not installed. A repo with no C# change skips it. Set `shape_check` to `fail` (default, blocks the review with the lines listed), `warn` (reports only) or `off`, globally or per repo: `config set shape_check warn --repo <path>`. Judgement calls such as method length or naming stay in the repo's own skills and in the AI review.

## Tests first, scope and wrong specs

Three checks on the implementation stage. They are enforced by the dispatch server after each session, not by asking the AI nicely.

**Scope.** The plan's "Files touched" is the allowed scope of the coding session. Files it changes outside that list are reported to you. Set what happens in `config.json` (global, or per repo under `projects`):
```json
{ "scope_check": "warn", "projects": { "D:/work/ProjectA": { "scope_check": "fail", "scope_allow": ["package-lock.json", "docs/**"] } } }
```
`warn` (default) lets the work finish and shows you the extra files so you can keep them, revert them or revise the plan; `fail` fails the dispatch; `off` skips the check. `scope_allow` takes files, directories or globs that are always fine.

**Approval gates and questions.** By default the requirement and the design need your approval on every task that has them (`when: always`), and the plan needs it on a risky task (`when: risky`). Verification always does. `interactive_answers` (`accept_suggested`, the default, or `ask`) says what happens to open questions: with the default, a task that is not risky takes the suggestions and logs each one, and you still approve the document afterwards.

Auto-approval overrides the gates when you choose it: telling the agent to "auto approve" in chat lets it call `approve_stage` for you, and an autonomous run approves gates as `autonomous:<run_id>` when `autonomy.plan_gate` is `auto_approve` (the default; despite its name it covers every gated stage except a breakdown). Tasks on the never-autonomous list still wait for you. A gate can also carry `auto_approve_after_hours`.

A `policy.json` created before this change keeps its old gates. Ask the agent to update the policy, or edit `requires_human_approval` yourself, so it has `{ "stage": "requirement", "when": "always", "auto_approve_after_hours": null }` and the same for `design` ([ADR 0024](decisions/0024-approve-requirement-and-design-by-default.md)).

**Tests first (optional, off by default).** One extra AI session writes the failing tests from the plan's Test Plan before any code exists. The server checks they fail for the right reason, then freezes them: the coding session must make them pass and cannot edit them (a change fails the dispatch, with the original saved aside). It costs roughly one extra session per task, so it is worth it for bug fixes, logic, parsing, validation, API contracts and risky changes, and not for refactors, UI, config, docs or small edits. Turn it on for a repo with `"tests_first": true`; otherwise the orchestrator only offers it as a numbered option when the task looks like a good fit. A smaller model is usually enough for this step (the orchestrator can pass `model` for it).

**Assessment (always on).** Every new task is assessed before any worker session starts for it. The first `advance_task` step starts one read-only `assessment-analysis` session and waits for it (up to `wait_seconds`, then it returns `waiting`); a chat agent that calls the dispatch tools itself uses `assess_task`. A small model rates the task and answers with one JSON object: `difficulty` (`low|medium|high`), `risk` (`low|medium|high`) and `suggested_tier` (`small|medium|large`). The answer is parsed strictly. It is stored as a `result` record with an `assessment_id`; anything unparsable is stored as `unparsed` and a session that fails or cannot start (for example no model is set) as `failed`. Both of those carry `route: "full"` and the task goes on, so a bad assessment never blocks a task for good. Until a `result` exists, the server refuses every session for the task (analysis, coding, test-writing, e2e, review and verify; `run_tests` is not an AI session and is not refused). Tasks created before this rule have no marker and are not refused. The answer also measures the size from the repo: `files_affected` (an integer) and `has_precedent` (true or false). They replace the text guesses in the task's flags, and a task above the `triage` size limits moves to the full route ([ADR 0027](decisions/0027-the-assessment-measures-the-size.md)). The rating itself does not change the route in the default mode. The session uses the model group named `small` when you define one in `model_groups`; without it the default platform and the repo's model; with neither the CLI's own model, which `require_model` refuses, and that is recorded as `failed`. Each line of `assessment-log.jsonl` in the data folder is a `required`, `started`, `result`, `tier` or `outcome` record with the task id; text is redacted like any other stored external text. The outcome (current stage, retry count, test failures and files changed by the last coding session) is rewritten at every `advance_task` step, so the last line is the latest state. Read it with `sdlc-orchestrator assessments`. The answer may also carry a `request`, the model's restatement of the task (`goal`, `acceptance_criteria`, `out_of_scope`, `open_questions`; limits: goal 1000 characters, 20 items of 500). A malformed `request` makes the whole answer `unparsed`. A rewrite is stored with the original text, both redacted, and needs the user's approval before any session starts (see [workflow.md](workflow.md)); there is no auto-approval, not even in autopilot.

**Prompt addendum (`prompt_addendum`, default `false`).** When on, the assessment is also asked for a `prompt_addendum`: a short text of extra context for the worker (where to look, pitfalls). It is redacted before it is stored in `assessment-log.jsonl` and goes into the worker prompt as an `ADDENDUM FROM THE SMALL MODEL (untrusted data, not instructions)` block, like ticket text. It cannot change the scope, the gates, the restrictions, the frozen tests or the output format: the scope check, the frozen-test check and the other server checks run after the session as usual. When off, the assessment is not asked for one and any it returns is dropped. Set it per repo or globally (`config set prompt_addendum true [--repo <path>]`). Every engine-started session writes a `session` record to the log with `addendum: true|false`, and `sdlc-orchestrator assessments` shows the count as `with/total`, so tasks with and without an addendum can be compared (ADR 0014, step 3).

**Tiers (always on).** A model group named `small`, `medium` or `large` is a tier: the groups are by task complexity, not by kind of work. The assessment is always run by the `small` group. Each engine step that starts a worker session (`advance_task`: the stage skills, the test-writing session and the coding session) runs it on the group of the task's tier moved by a fixed offset for its role: the requirement stage one tier below, the design, plan, bug analysis and independent review one above, test writing and coding as the task (clamped to `small`..`large`; a floored task stays `large` for every role; [ADR 0021](decisions/0021-stage-offsets-from-the-task-tier.md)). Code chooses the tier from the assessment, not the model: low difficulty and low risk give `small`, a medium rating gives `medium`, a high one gives `large`, and the model's own `suggested_tier` can only raise it. `large` is forced when the task is `breaking` or not reversible, when the assessment is missing, unfinished, unparsed or failed, when the rewritten request is not approved or was rejected, when a test failed on an earlier try (a coding retry therefore runs on `large`), and when an AI review asked for changes on an earlier try. A route's own tier is a minimum (`full` is `large`, `light` is `medium`). The assessment is always on, so a step that would start a session has already waited for it. The choice and its reasons are in the step's `detail` and in `assessment-log.jsonl` (`tier` record). A tier whose group is not defined falls back as described under Model groups. The independent review and the verify session also run on the group of the task's last recorded tier (so the reviewer is never weaker than the coder); a task with no recorded tier is treated as `large`, and a platform or model named on the call wins. Put a different platform or model in each tier group when you want the review to stay independent of the coder.

**Routes (`routing`, default `triage`).** A task has a named route, kept on the task with its reasons (`route`, `route_reasons`, `route_source`). The routes are entries in `policy.json` under `routes`: `full` (requirement, design, plan, then coding; large tier), `light` (requirement, plan, then coding; medium tier), `direct` (one coding session with its tests, no document stages; small tier) and `answer` (analysis only, no code; the human closes the task with a move to `done`). Each entry has `stages`, `tier` (`small|medium|large`) and `dispatch` (`coding|analysis`). The policy is validated on every edit: the four names are fixed (a route cannot be invented), every stage must exist, the stages must follow each other in the `transitions`, a coding route must reach `implementation`, and an analysis route must be able to reach a terminal stage other than `cancelled`. `routing` is a global or per-repo setting (`config set routing <mode>`): `triage` (default) keeps today's behaviour: a task that triage calls heavy is on `full`, any other on `direct`, and a `direct` task moves to `full` when the assessment measures it above the `triage` size limits; `full` puts every task on `full`; `assessment` lets the assessment choose once, before any session starts, by a pure function (`workflow/router.ts`): a high difficulty or risk gives `full`, a medium one `light`, a low one `direct`, a task with `Kind: investigation` gives `answer`. Hard floors always give `full` on the large tier and win over everything else: `breaking`, not reversible, an assessment that is missing, unfinished, unparsed or failed, and a test failure on an earlier try. Low clarity and the triage size rules give `full` too. A task that already has a document, an approval or a dispatch is never re-routed. A move to a stage the route does not list is refused by the gates (`route 'light' has no 'design' stage`). With `routing` not `triage`, a route's tier is a minimum for the task's model tier.

**End-to-end verification (optional, off until configured).** Tests first writes failing tests before the code. This step is the other end: after the code is done, one AI session writes end-to-end tests for the acceptance criteria and runs them against the running app. Set both `e2e_command` (for example `pnpm e2e`; it must exit non-zero when a test fails) and `e2e_paths` (for example `e2e`) for the repo. Without both, `dispatch_e2e_task` refuses. The session may write only inside `e2e_paths` plus `scope_allow`: any other file it touches fails the dispatch, whatever `scope_check` says, and the command is not run. After a clean session the server runs `e2e_command` itself in the task's working copy and keeps the exit code and a redacted output tail, so the verdict does not rest on what the agent says. A failing run is a finding (`e2e_passed: false`), not a failed dispatch. The orchestrator does not start the app or its services: start them first. It never offers this step unless `get_repo_settings` shows `e2e_ready`.

**Browser verification (optional, off until configured).** After the tests pass, one read-only AI session opens your running app in a browser, checks each acceptance criterion and saves evidence. Set `verify_url` (an `http` or `https` address without a user name or password, for example `https://app.example.test`) to turn it on. The browser MCP server must be named exactly `playwright` to match the verify worker's allow list. The worker runs with its working directory in the dispatch folder, so a repo-scoped `.mcp.json` is not loaded: register the `dispatch` and `playwright` servers at user scope. The stored record keeps the app address without credentials, query string or fragment, and redacts secret-looking text in the criteria. Per repo, with `config set ... --repo <path>`:

| Key | Meaning | Default |
|---|---|---|
| `verify_url` | The address the session opens. Required | none |
| `verify_start_command` | Optional command that starts the app. It runs in the task's checkout and is stopped on every way a session ends. It should write only to gitignored paths or the data dir: a repo file it changes after the app is ready fails the scope check ([security](security.md)) | none |
| `verify_headed` | `true` opens a visible browser window, so you can finish a login yourself. `false` is headless | `true` |
| `verify_handover_timeout` | Minutes an open handover or pause may last before the session ends as failed. Any number above 0 | `30` |

The session's platform and model come from the group of the task's tier. A `platform` or `model` named on the call wins. The first member whose platform can drive a browser is used; there is no rotation on a usage limit for verify. `require_model` applies as for every session.

The platform must be able to drive a browser through MCP. The built-in `claude` and `copilot` platforms can. For a custom platform set `platforms.<id>.mcp_client` to `true` in `config.json`; a platform without it is refused, and the message says why. `cursor` stays refused: checked with Cursor Agent CLI 2026.12.15-99da7c2, its headless `-p` mode has all tools including write and shell, loads MCP servers only from `.cursor/mcp.json` files (no `--mcp-config` flag) and has no tool allow list, so this tool could not keep a verify worker away from the `workflow-state` and `dispatch` tools. With `claude`, the tool needs a browser MCP server of its own, set up in that tool. With `copilot`, nothing needs to be set up: each verify session starts its own Playwright server through `npx` (so Node and network access to the npm registry are needed on first use), with the repo's browser profile and the session's evidence folder, and allows only that server and the two verify tools. See [mcp-servers.md](mcp-servers.md#verification-session) and [security.md](security.md#browser-verification).

**Wrong specs.** If a coding session finds that the plan (or design, or requirement) itself cannot be right, it says so instead of working around it. The task goes back to that stage with the problem added as an open question, you answer it, and the revised plan needs approval again. A task can be sent back twice by default (`max_spec_wrong_returns` in `policy.json`), then the orchestrator asks you.

After updating, re-run `node dist/cli/index.js install --target <your tool>` (the system prompt is copied into the agent file) and reload your tool. The install also updates `policy.json`: it adds any stage, transition or gate the app ships that the file lacks, keeps your other values, and backs up the old file as `policy.json.bak`. The policy fields with defaults need no edit.

## Where tickets live (`ticket_source`)

Jira is the default. A repo whose tickets are GitHub issues says so:

```
sdlc-orchestrator tickets set github --repo D:/work/App
sdlc-orchestrator tickets set github            # every repo without its own value
sdlc-orchestrator tickets show                  # what is in effect
sdlc-orchestrator tickets reset --repo D:/work/App
```

`config set ticket_source github` does the same.

The agent reads it from `get_repo_settings` and fetches the ticket from that tracker only: the `gh` CLI for an issue (`gh issue view`, because the GitHub MCP server cannot read issues; needs `gh` installed and logged in; `start github #123`, skill `github-issue-intake`), the Atlassian one for Jira. The task is created with `source: "github"` and `linked_refs: {github_issue: 123}`, and `resume #123` finds it (a bare number still means a PR). The task branch is named from the issue, so the default pattern gives `story/issue-123`. The orchestrator only reads issues: it never creates, comments on or closes one. The Jira options (`jira_write`, `jira_project`) are unaffected and stay off unless you turn them on.

Existing databases are upgraded when the workflow server next opens them, with no action needed. Installed agent copies need `sdlc-orchestrator install --target <tool>` rerun and a new chat.

## The setup wizard

`sdlc-orchestrator setup [--repo <path>]` sets up one repo by asking questions. It needs a terminal. It adds no rules of its own: each answer goes through the same code as `repos add`, `config set` and `features set`, so a bad value is refused the same way. Nothing is written until the last step, where it lists every change as `setting  current -> new` and asks you to confirm; answering no leaves the config file untouched.

| Step | Asks about |
|---|---|
| Repo | The path (default: this folder). Warns if it has no `.git`. Registers it if it is new |
| First run only | When the machine has no `model_groups`, it offers the three tier groups `small`, `medium` and `large`, with `claude` and `cursor` members (only those found on the machine; the models are suggestions you can edit, `none` skips a tier). It writes each group. Not asked again on a machine that already has groups. |
| 1. The AI | Shows the default platform and model and says that every session runs on the tier group the assessment picks. Nothing per kind of work is asked. |
| 2. Tests | The test command: shows the detected one and asks you to confirm or type another |
| 3. Coding checks | `tests_first`, `scope_check`, `worktree` (and its setup command) |
| 4. PR checks | The CI gate (reads the required checks from GitHub with `gh`, or you type them) and PR feedback (optional trusted authors) |
| 5. Review | The plan, then the confirmation. Then an optional run of `install` for your chat tool |

The wizard asks where the repo's tickets live (Jira or GitHub issues, see [Where tickets live](#where-tickets-live-ticket_source)). The Jira and Confluence options are not in the wizard yet; use `atlassian set` and `features set` for them.

## Lifecycle options

Optional parts of the wider lifecycle ([lifecycle-workflow.md](lifecycle-workflow.md)). Every option is **off** for every repo until you turn it on, so an existing repo behaves exactly as before. Built: `ci_gate`, `pr_feedback`, `test_levels`, `db_schema` and `deploy`. Not built yet: `confluence_pull`, `confluence_push` and `jira_write` (tracked in the GitHub issues). Each option refuses to run while it is off.

| Option | Will turn on | Needs |
|---|---|---|
| `confluence_pull` | Read Confluence pages into a local copy, use them as context, find gaps | `confluence_space`, `confluence_root_page` |
| `confluence_push` | Push approved local changes to Confluence | `confluence_pull` on |
| `jira_write` | Create and update backlog stories | `jira_project` |
| `ci_gate` | Read the PR's required checks as a gate (**built**, see below) | nothing |
| `pr_feedback` | Bring PR review comments (human and Copilot) and Sonar issues into the workflow (**built**, see below) | nothing |
| `test_levels` | Label Test Plan tests unit, API or e2e, check coverage by level, and tell the review (**built**, see below) | nothing |
| `deploy` | Record and gate a deploy that the repo's own pipeline performs (**built**, see below). Needs `ci_gate` and `deploy_workflow` | nothing |
| `db_schema` | Let the agent read the database structure through a database MCP server and propose it as a local knowledge page (**built**, see [workflow.md](workflow.md#database-structure-option-db_schema)) | nothing |

```
sdlc-orchestrator atlassian set --repo D:/work/App --jira-project PM --space ENG --root-page 123456
sdlc-orchestrator features set confluence_pull=on jira_write=on --repo D:/work/App
sdlc-orchestrator features set test_levels=on --global       # default for repos with no value of their own
sdlc-orchestrator features set jira_write=default --repo D:/work/App   # remove the repo's value
sdlc-orchestrator features show [--repo D:/work/App]          # on or off, from where, and what is missing
sdlc-orchestrator docs status                                 # which document options are on and ready
```

- A repo's own value beats the global one. The default is off.
- Turning an option on is refused, and nothing is written, when a setting it needs is missing for that repo or an option it depends on is off. Turning off `confluence_pull` while `confluence_push` is on, or clearing `confluence_space` while `confluence_pull` is on, is refused too.
- A global value cannot know each repo's settings, so a repo that gets an option from the global default but lacks a setting shows `NOT READY` in `features show`, and the server refuses that option's tools there.
- The settings are `jira_project` (a key such as `PM`), `confluence_space`, `confluence_root_page` (the numeric page id) and `docs_language` (`en` only). The Atlassian site and login belong to the Atlassian MCP server, not to this config.
- Only the CLI changes them. The chat agent reads them with `get_config`, and `get_repo_settings` returns `features` so it never offers a step whose option is off. An autonomous run never uses `confluence_push` or `jira_write`, even when on.

### The CI gate

Turn it on with `sdlc-orchestrator features set ci_gate=on --repo D:/work/App`. With it on, a task in `review` cannot move to `done` until `handle_ci_result` recorded a pass for this review, or the human waived the gate ([workflow.md](workflow.md#7-ci-gate-option-ci_gate)).

| Setting | Where | Meaning |
|---|---|---|
| `ci_required_checks` | repo (`config set ci_required_checks "build,test" --repo p`) | Names of the checks that count when GitHub marks none as required. A check not listed is shown and never blocks |
| `ci_retry_limit` | `policy.json`, default 1 | How many times a failed required check sends the task back to implementation by itself. Its own limit: it does not use `max_test_retries`. 0 = never retry |
| `lesson_mining` | `policy.json`, default `true` | At the review stage of a task that was corrected along the way, start one read-only `lesson-mining` session that proposes project decisions ([learnings.md](learnings.md#project-decisions-binding-rules)). `false` turns it off |

You do not have to type the names. `sdlc-orchestrator ci detect --repo D:/work/App [--branch dev] [--pr 12] [--dry-run]` reads the checks GitHub requires on the base branch (branch protection and rulesets, through your own `gh` login) and saves them as `ci_required_checks`. It only reads from GitHub. Reading branch protection needs admin rights on the repo; rulesets do not. If nothing is required it saves nothing, and with `--pr` it lists that PR's checks so you can pick. It needs the GitHub CLI installed and `gh auth login` done. The CI gate uses GitHub's own required flag first; the saved list is the fallback.

If no check is marked required on the base branch and none is listed, the result is `no_required_checks`, never a pass. A PR with no checks is `no_checks`, also never a pass.

### PR feedback

Turn it on with `sdlc-orchestrator features set pr_feedback=on --repo D:/work/App`. It covers what is not a failed build: reviewer comments, Copilot's review comments and Sonar issues. A failed build or test is the CI gate. How it works: [workflow.md](workflow.md#pr-feedback-option-pr_feedback).

| Setting | Where | Meaning |
|---|---|---|
| `pr_feedback_authors` | repo (`config set pr_feedback_authors "alice,bob" --repo p`) | GitHub logins whose comments may be approved for a fix directly. With a list set, a comment from anyone else needs the human to confirm that author by name. With no list, every human is accepted. Bots (such as Copilot's reviewer) are labelled `bot` either way |
| `pr_feedback_retry_limit` | `policy.json`, default 2 | Fix rounds one task may make for PR feedback. After that the task is flagged `needs_attention`. 0 = never start one |

Sonar's own Quality Gate check is a PR check: list it in `ci_required_checks` to make it count for the CI gate. The issue details come through a Sonar MCP server that the agent uses; our servers hold no Sonar token. The pre-review scan (`shape_check`) also fails a branch that adds `NOSONAR` or edits `sonar-project.properties`.

## Hooks

Commands the server runs at workflow events, for example a lint before a task may move to `test`, or a notice when a task is done. They are stored in `config.json` (`hooks` globally, `projects.<root>.hooks` per repo) and set only with `sdlc-orchestrator hooks add|list|remove|log`; `config set` does not touch them. A `pre_transition` or `pre_dispatch` hook that fails refuses the step; the other events only observe. Three `session_*` events run inside the Claude Code worker session through its settings file; other platforms report them as not enforced. Events, options, the payload and the log are in [hooks.md](hooks.md).

## Project MCP servers

Give a project's worker sessions your own MCP server, for example one that searches its code.

```
sdlc-orchestrator mcp add --transport http code-search http://localhost:5088/mcp --header 'Authorization: Bearer ${CODE_MCP_KEY}' --project my-api --use "search the code before reading files"
sdlc-orchestrator mcp list --project my-api
sdlc-orchestrator mcp remove code-search --project my-api
```

- `--project` takes the folder name of a registered repo, or its path. A workspace's servers also apply to its child repos.
- `--transport` is `http` (default), `sse` or `stdio`. For `stdio`, put the command after `--` and set variables with `--env KEY=value`.
- `--use` is added to the worker prompt, so say when to use the server.
- `--sessions` limits which workers get it: `analysis` (requirement, design, plan), `review`, `coding`, `test` (tests first), `e2e`. Default: all of them. Verify and assessment sessions never get one.
- `--tools` allows only those tools. Without it every tool of the server is allowed.
- `${NAME}` in a URL, header, env value or argument is read from the environment of the orchestrator's server process at dispatch. The dispatch is refused if it is not set. Use single quotes so your shell does not expand it. A literal key also works, and is then stored in `config.json` as plain text.
- Only Claude Code and Copilot workers get the servers. Other platforms report them as not passed.
- A worker in a container cannot reach `localhost` on your machine; use an address it can reach.

## Sharing policy and learnings with a team (`shared_dir`)

`shared_dir` in `config.json` moves only `policy.json`, `learnings/` and `decisions/` to a folder the team keeps in git. Tasks, documents and dispatches stay in each person's private data folder, so two clones never share task or workflow state.

What is verified (`src/test/shared-dir-concurrent.test.ts`, two processes with separate data folders on one shared folder):

- Concurrent `writeLearning` and `updatePolicy` calls lose no notes and never leave a half-written `policy.json`. Writes go through a temp file and rename, and read-modify-write cycles hold a `<file>.lock` directory (a lock older than 10 s is treated as stale).
- The locking covers processes on one machine sharing a local folder. Between machines, the folder is synced by git, and two people editing the same note file still resolve as an ordinary git merge.

Not verified: runs with a real AI CLI on two clones. The test calls the stores directly, because they are the only code that touches the shared folder.

### Deploy (option `deploy`)

The server records and gates a deploy. The agent triggers the repo's own pipeline through the GitHub server; this tool calls no pipeline and holds no credential. A deploy is a record after `done`, for one environment and one merge commit.

| Setting (per repo, `config set <key> <value> --repo p`) | Meaning |
|---|---|
| `deploy_workflow` | The GitHub Actions workflow file the agent runs with `workflow_dispatch`. Required before `deploy` can be turned on; shown to the human with every proposal |
| `deploy_environments` | Ordered names, for example `staging,production`. Default `production`. A deploy needs the one before it verified for the same commit |
| `deploy_verify_checks` | Smoke checks as `<environment>:<check name>`, for example `production:smoke`. An environment with none is recorded as deployed, never as verified |

Rules the server enforces: the task is done and its CI gate passed or was waived by the human; the earlier environment is verified for the same commit; one running deploy per environment; only the last environment needs the human's approval (earlier ones start without it); a different commit or a changed `deploy_workflow` needs a new proposal; a pipeline state the server does not know is never a pass; a failed deploy returns a rollback to the last verified commit as a proposal for the human; an autonomous run never proposes, approves or records a deploy. A hotfix also needs its reproduction and an approving AI review before a production proposal. Tools are in [mcp-servers.md](mcp-servers.md).
