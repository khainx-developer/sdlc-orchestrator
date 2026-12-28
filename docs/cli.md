# Command line reference

Every `sdlc-orchestrator` command and setting. `sdlc-orchestrator --help` prints the same list. For what the settings mean see [configuration.md](configuration.md); for the overview see the [README](../README.md).

## Set up a repo

**Use the wizard.** `sdlc-orchestrator setup [--repo D:/work/ProjectA]` needs a terminal and asks plain questions in five steps:

| Step | What it asks |
|---|---|
| First run only | On a machine with no model groups, the wizard offers the three tier groups `small`, `medium` and `large` (members: claude and cursor-agent when found on the machine, e.g. `claude:claude-haiku-5-5`, `cursor:claude-haiku-5-5`) |
| 1. AI and model | Optionally, a platform and a model per kind of work (triage, analysis, coding, test, review). A role left alone uses `default_platform` and that platform's model; `default` clears a role you set earlier |
| 2. Tests | The test command (it offers the one it detected) |
| 3. Coding checks | Tests first, what to do about files outside the plan, a git worktree per task, a static analysis command (the dependency audit is detected from the lock file) |
| 4. Pull requests | The CI gate (it can read the required checks from GitHub with your `gh` login), PR feedback, and database structure through a database MCP server |
| 5. Review | Every change, current value next to the new one, then one confirmation. After that, an offer to install the agent for your chat tool |

Setup is done only with the CLI; the chat agent can read the configuration but cannot change it. **Changing one thing later** does not need the wizard. The same code runs behind each command (omit `--repo` on `config set` for a global setting):

```
# register, list, unregister repos
sdlc-orchestrator repos add D:/work/ProjectA
sdlc-orchestrator repos list
sdlc-orchestrator repos remove D:/work/ProjectA

# optional: run a command at a workflow event (see docs/hooks.md)
sdlc-orchestrator hooks add lint-first --event pre_transition --stage test --command "npm run lint" --repo D:/work/ProjectA

# what is configured now
sdlc-orchestrator config show --repo D:/work/ProjectA

# which AI does the work (claude | copilot | cursor | codex | a custom id) and with what model
sdlc-orchestrator config set default_platform copilot                 # used when no group applies
sdlc-orchestrator model set gpt-6-luna --repo D:/work/ProjectA        # model for this repo when no group applies; the repo must be registered (reset: model reset)
sdlc-orchestrator model show --repo D:/work/ProjectA                  # the repo model and the three tier groups
sdlc-orchestrator groups add small claude:claude-haiku-5-5 cursor:claude-haiku-5-5   # the small tier: members run in order, moving on at a usage limit
sdlc-orchestrator groups add medium claude:claude-sonnet-5-5
sdlc-orchestrator groups add large claude:claude-opus-5-5
sdlc-orchestrator groups add small claude:claude-haiku-5-5 cursor:claude-haiku-5-5 --rotate   # each dispatch starts at the next member
sdlc-orchestrator groups list | groups remove <name>

# how tests run
sdlc-orchestrator config set test_command "dotnet test App.sln" --repo D:/work/ProjectA
sdlc-orchestrator config set static_analysis_command "semgrep --config auto --error" --repo D:/work/ProjectA   # security pass before the AI review (the dependency audit is detected)

# run several stories in parallel: each task codes in its own git worktree (off by default)
sdlc-orchestrator config set worktree true --repo D:/work/ProjectA
sdlc-orchestrator config set worktree_setup "npm ci" --repo D:/work/ProjectA   # run once in each new worktree
sdlc-orchestrator config set e2e_command "pnpm e2e" --repo D:/work/ProjectA     # enables the optional end-to-end step
sdlc-orchestrator config set e2e_paths "e2e" --repo D:/work/ProjectA            # the only folders that step may write to
sdlc-orchestrator config set verify_url https://app.example.test --repo D:/work/ProjectA   # enables the optional browser verification
sdlc-orchestrator config set verify_start_command "npm run dev" --repo D:/work/ProjectA  # optional: start the app first
sdlc-orchestrator config set verify_headed false --repo D:/work/ProjectA                 # default true (visible window)
sdlc-orchestrator config set verify_handover_timeout 45 --repo D:/work/ProjectA          # minutes, default 30
sdlc-orchestrator config unset worktree --repo D:/work/ProjectA

# checks on coding sessions
sdlc-orchestrator config set tests_first true --repo D:/work/ProjectA          # write and freeze failing tests first
sdlc-orchestrator config set routing assessment --repo D:/work/ProjectA        # let the assessment choose the route (full | light | direct | answer)
sdlc-orchestrator assessments [--repo <path>] [--by-tier | --by-stage] [--json]  # assessment next to the outcome, one row per task; --by-tier compares small, medium and large; --by-stage shows sessions and re-runs per stage and tier
sdlc-orchestrator config set scope_check fail --repo D:/work/ProjectA          # off | warn (default) | fail
sdlc-orchestrator config set scope_allow "package-lock.json,docs/**" --repo D:/work/ProjectA

# browser verification sessions (only in a terminal you type in; scripts and AI agents are refused, except status)
sdlc-orchestrator verify status [<dispatch-id>]                  # no id: the running verify sessions; with an id: what that session is doing and waits for
sdlc-orchestrator verify done <dispatch-id> [--note "<text>"]    # you finished the manual step it asked for (login, MFA)
sdlc-orchestrator verify pause <dispatch-id>                     # pause at the next checkpoint
sdlc-orchestrator verify resume <dispatch-id>
sdlc-orchestrator verify profile clear --repo D:/work/ProjectA   # delete the saved browser profile (refused while a session of that repo runs)

# branch names (default story/{key}; {key} = Jira key, else task id)
sdlc-orchestrator branch set "feature/{key}" --repo D:/work/ProjectA   # needs {key}, {jira_key} or {task_id}; a repo override needs a registered repo
sdlc-orchestrator branch show
```

Settings take effect on the next dispatch. Every setting and its meaning: [docs/configuration.md](configuration.md) (worktrees, base branches, workspaces with several repos, independent review, routing).

## Command reference

```
setup     [--repo <path>]      (the wizard: platform, models, tests, checks, CI gate, PR feedback, database structure; shows every change and writes only after you confirm)
install   --target copilot-cli|claude|cursor|all [--repo <path>]... [--mode global|repo] [--platform p] [--dry-run]
          also: --small, --medium, --large (the tier groups, each `platform:model[,platform:model]...`), --test-command, --no-integrations, --jira-server, --github-server, --github-token-env
repos     list | add <path>... | remove <path>...
config    show [--repo p] | set <key> <value> [--repo p] | unset <key> [--repo p] | add-project <p> | remove-project <p>
model     show | set <name> --repo p | reset --repo p      (the repo must be registered)
branch    show | set <pattern> [--repo p] | reset [--repo p]      (a pattern needs {key}, {jira_key} or {task_id}; a repo override needs a registered repo)
ui        [--port N] [--open]      (local dashboard: inbox, tasks, documents, cost, autopilot, approve and answer; --read-only for view only; see docs/dashboard.md)
advance   <task_id|JIRA-KEY|PR#> [--follow] [--wait N] [--dry-run] [--review] [--json]      (do the next requirement/design/plan step the server chooses; see below)
tasks     list | stats [--repo p] [--days N] [--json] | show <task_id|JIRA-KEY|PR#> [--stage plan] | edit <ref> [--title t] [--description d] (interactive terminal only) | remove <task_id> [--yes] [--with-children]
dispatches usage [--task id] [--days N] | prune [--days N] [--yes]
features  show [--repo p] | set <option>=on|off|default ... (--repo p | --global)      (optional lifecycle options, all off; see docs/configuration.md)
atlassian set --repo p [--jira-project KEY] [--space KEY] [--root-page ID] | show [--repo p]
docs      status [--repo p]
ci        detect --repo p [--branch b] [--pr N] [--dry-run]      (read the checks GitHub requires on the base branch with your gh login, save them as ci_required_checks)
hooks     list [--repo p] | add <name> --event e --command c [--repo p] [--stage a,b] [--tool a,b] [--timeout N] | remove <name> [--repo p] | log [--tail N]
mcp       add [--transport http|sse] <name> <url> --project <name|path> [--header "K: V"]... | add --transport stdio <name> --project p [--env K=V]... -- <cmd> [args]
          [--sessions analysis,review,coding,test,e2e] [--tools a,b] [--use text] | list [--project p] | remove <name> --project p      (see docs/configuration.md)
autopilot list | status | logs | enable | disable | start --repo p [--tasks a,b] [--hours N] [--max-dispatches N] [--no-engine] | start --resume <run_id> | status | stop | report
evals     check | run [--case name] [--skill name] [--platform p] [--model m] [--repeat N]
knowledge claims | repair | check-module | freshness      (checks of knowledge pages against the code they cite)
verify    status | done | pause | resume | profile clear     (browser verification sessions; all but status need an interactive terminal)
```

**`advance`** does one step of a task's requirement -> design -> plan -> implementation -> test stages, chosen by the server (the same logic as the `advance_task` tool). It prints the action, its outcome and the next action. `--wait N` waits up to N seconds (0 to 55) for a running dispatch; `--follow` repeats the step (waiting 30 seconds at a time unless `--wait` is given) until the next action needs a human: open questions, a plan approval, or a judgment call. `--dry-run` only shows the action. `--review` starts the optional independent AI review at the review stage (only when you want it). `--json` prints the result. It starts real worker sessions, so it costs tokens like a dispatch. It never approves or waives a gate. It stops at `needs_judgment` for a parked task, a dispatch that changed files although read-only, a stage after `review`, a coding session that reports a wrong spec, and a stage that used `max_dispatch_retries + 1` attempts. See [workflow.md](workflow.md#3-the-analysis-stages).

`sdlc-orchestrator --help` has the full text. Settings keys for `config set`: `deploy_environments`, `deploy_workflow`, `deploy_verify_checks` (see [configuration.md](configuration.md#deploy-option-deploy)), `model`, `branch_pattern`, `ticket_source` (also `tickets set`), `test_command`, `dependency_audit_command`, `static_analysis_command`, `tests_first`, `prompt_addendum`, `routing`, `scope_check`, `scope_allow`, `redact_secrets`, `require_model`, `e2e_command`, `e2e_paths`, `verify_url`, `verify_start_command`, `verify_headed`, `verify_handover_timeout`, `worktree`, `worktree_setup` (per repo, or global without `--repo`); `ci_required_checks`, `pr_feedback_authors` (per repo only); `default_platform`, `dispatch_timeout_minutes`, `dispatch_retention_days`, `max_concurrent`, `platforms.<id>.model`, `platforms.<id>.max_concurrent`, `platforms.<id>.runtime` (`local` or `container`), `container.image`, `container.engine`, `container.network`, `container.memory_mb`, `container.cpus`, `container.env`, `autopilot.platform`, `autopilot.agent`, `autopilot.command`, `autopilot.interval_seconds`, `autopilot.tick_timeout_minutes` (global only).

What `install` writes (copilot-cli and cursor never modify the repo; `--repo` only updates the orchestrator's config):

| Target | Agent file | MCP servers |
|---|---|---|
| `copilot-cli` | `~/.copilot/agents/sdlc-orchestrator.agent.md` | `~/.copilot/mcp-config.json` |
| `claude` | `~/.claude/agents/sdlc-orchestrator.md` and the `/sdlc-orchestrator` command, `~/.claude/commands/sdlc-orchestrator.md` (with `--scope repo`, both go under the repo's `.claude/`) | runs `claude mcp add --scope user` for both servers, plus the Atlassian and GitHub servers unless `--no-integrations` (existing ones are kept, except `github`, which is replaced so it carries your token; sign in to Jira once with `/mcp`) (needs the `claude` command on PATH; otherwise prints the commands) |
| `cursor` | `~/.cursor/agents/sdlc-orchestrator.md` | `~/.cursor/mcp.json` |

In Claude Code, type `/sdlc-orchestrator <task, ticket key or task id>` to hand a request to the agent without having to ask for it by name. With no text it lists the pending tasks. The agent's description also asks Claude to pick it on its own for tickets and task ids.

The Claude agent file also sets `disallowedTools: Edit, Write, NotebookEdit`, so the chat agent cannot edit repo files itself and must use `dispatch_coding_task`. Copilot CLI and Cursor have no such setting here; the system prompt alone tells them. A shell command can still write a file, so this is a guard, not a sandbox.

The orchestrator's own config is written last, with the same checks as `config set`. `--small`, `--medium`, `--large` and `--platform` are all validated first, so a bad value is refused and `config.json` is not changed. The agent files and MCP entries for the chosen target are already written by then, and the install can be repeated safely. `--dry-run` prints every path and command and writes nothing.

Existing MCP config files are merged and backed up as `.bak` (comments in them are not preserved). With `copilot-cli --repo`, the folder is added to Copilot CLI's `trustedFolders` so it can load that folder's `.mcp.json`; review a project's MCP server definitions before trusting it.

`install` also updates `policy.json` in the data folder. It adds any stage, transition and approval gate that the app ships and the file lacks (for example `bug-analysis` and `verification`), and keeps every other value. The old file is copied to `policy.json.bak` first, and `--dry-run` only prints what would change. A file that would fail validation is left alone and the command exits with an error.

**After pulling an update:** `npm run build`, then `sdlc-orchestrator install --target <tool>`, then open a new chat. Because install updates the policy, a stage the app ships cannot be missing from a reinstalled `policy.json`, so a stage removed by hand comes back on the next install.
