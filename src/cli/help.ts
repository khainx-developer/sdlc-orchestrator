export const HELP = `sdlc-orchestrator setup [--repo <path>]
                    guided setup of one repo: asks plain questions (AI and model, tests, checks, CI gate, PR feedback), shows what it
                    detected, lists every change next to the current value, and writes only after you confirm. Start here.

sdlc-orchestrator install [options]

  --target <t>        copilot-cli (~/.copilot) | claude | cursor | all        (required)
  --mode <m>          global (default): agent + servers for all projects; repos named with --repo are
                      registered in the global config
                      repo: for claude only, also put the agent file inside each --repo
                      (copilot-cli, cursor: always user-global; --repo only updates config.json)
  --repo <path>       repository; repeat for several. Registered in ~/.ai-sdlc-orchestrator/config.json
  --platform <p>      default AI platform for dispatched work: claude | copilot | cursor | codex | <custom id>
  --no-integrations   do not register/allow the Jira (Atlassian) and GitHub MCP servers
  --jira-server <name>    MCP server key for Jira (default com.atlassian/atlassian-mcp-server)
  --github-token-env <VAR>  environment variable holding a GitHub token for the GitHub MCP server (Claude Code and Cursor; default: gh auth token; Copilot signs in on its own)
  --github-server <name>  MCP server key for GitHub (default io.github.github/github-mcp-server)
  --small|--medium|--large <platform:model[,platform:model]...>
                      the model group of that tier, members in the order to try; the assessment picks the tier for each session
  --test-command <c>  test command to record for the registered repo(s)
  --dry-run           show what would be written, change nothing
  -h, --help

sdlc-orchestrator advance <task_id|jira-key|pr#> [--follow] [--wait N] [--dry-run] [--review] [--json]
                                                                     do the next requirement/design/plan step the server chooses (one action; --follow repeats until a human is needed; --wait N seconds for a running dispatch, max 55; --dry-run only shows the action; --review starts the optional independent AI review at the review stage)
sdlc-orchestrator ui [--port N] [--open] [--read-only]              local dashboard (inbox, tasks, documents, cost, autopilot) on 127.0.0.1; approve a gate and answer open questions from it unless --read-only; Ctrl+C stops it
sdlc-orchestrator repos list | add <path>... | remove <path>...   manage registered repos in the global config
sdlc-orchestrator model show [--repo <path>]                        the repo model and the small, medium and large tier groups
sdlc-orchestrator model set <name> --repo <path>                   model name as the repo's AI CLI expects it
sdlc-orchestrator model reset --repo <path>
sdlc-orchestrator groups list | add <name> <platform>[:<model>]... [--rotate] | remove <name>   model groups; the groups named small, medium and large are the tiers the assessment picks from. A group tries its members in order and moves to the next when one hits a usage limit; with --rotate each new dispatch starts at the next member instead of the first
sdlc-orchestrator branch show [--repo <path>]                      branch naming pattern in effect (default story/{key})
sdlc-orchestrator branch set <pattern> [--repo <path>]             e.g. feature/{key}; without --repo sets the global pattern
sdlc-orchestrator branch reset [--repo <path>]                     back to the default (or the global pattern, for a repo)
sdlc-orchestrator tickets show [--repo <path>]                     where tickets live: jira (default) or github (issues, read with the gh CLI)
sdlc-orchestrator tickets set <jira|github> [--repo <path>]        without --repo sets the global value; --repo overrides it for one repo
sdlc-orchestrator tickets reset [--repo <path>]                    back to the default (or the global value, for a repo)
sdlc-orchestrator config show [--repo <path>]                      everything configured, global and per repo
sdlc-orchestrator config add-project <path>                        register a repo
sdlc-orchestrator config remove-project <path>
sdlc-orchestrator config set <key> <value> [--repo <path>]         without --repo: a global setting. Keys: model, branch_pattern, test_command, lint_command, typecheck_command, dependency_audit_command, static_analysis_command, tests_first, prompt_addendum, routing, scope_check, shape_check,
                                                                   scope_allow, redact_secrets, e2e_command, e2e_paths, ci_required_checks, pr_feedback_authors, worktree, worktree_setup, verify_url, verify_start_command, verify_headed, verify_handover_timeout (repo); default_platform,
                                                                   dispatch_timeout_minutes (global); max_concurrent (global); platforms.<id>.model|max_concurrent|runtime (global; runtime = local|container); container.image|engine|network|memory_mb|cpus|env (global);
                                                                   autopilot.platform|agent|command|interval_seconds|tick_timeout_minutes|max_concurrent_turns (global)
sdlc-orchestrator config unset <key> [--repo <path>]               e.g. config set worktree true --repo D:/work/App
sdlc-orchestrator features show [--repo <path>]                     lifecycle options (confluence_pull, confluence_push, jira_write, ci_gate, pr_feedback, test_levels, db_schema, deploy): on or off, and why
sdlc-orchestrator features set <option>=on|off|default ... (--repo <path> | --global)   all off until turned on; a repo's value beats the global one
sdlc-orchestrator atlassian set --repo <path> [--jira-project KEY] [--space KEY] [--root-page ID] [--language en]   what the options above need (clear one with an empty value)
sdlc-orchestrator atlassian show [--repo <path>]
sdlc-orchestrator docs status [--repo <path>]                       per repo: which document options are on and ready, and the pages pulled so far
sdlc-orchestrator ci detect --repo <path> [--branch <b>] [--pr <n>] [--dry-run]   read the checks GitHub requires on the base branch (uses your gh login) and save them as ci_required_checks;
                                                                     --pr lists that PR's checks when nothing is required, so you can pick
sdlc-orchestrator mcp add [--transport http|sse] <name> <url> --project <name|path> [--header "Name: value"]...
sdlc-orchestrator mcp add --transport stdio <name> --project <name|path> [--env KEY=value]... -- <command> [args...]
                                                                     give a project's worker sessions (Claude Code, Copilot) your own MCP server.
                                                                     [--sessions analysis,review,coding,test,e2e] [--tools a,b] [--use "when to use it"]; \${VAR} is read from the environment at dispatch
sdlc-orchestrator mcp list [--project <name|path>]                   secrets are masked
sdlc-orchestrator mcp remove <name> --project <name|path>
sdlc-orchestrator hooks list [--repo <path>]                        commands the server runs at workflow events (global ones, and each repo's)
sdlc-orchestrator hooks add <name> --event <e> --command "<cmd>" [--repo <path>] [--stage a,b] [--timeout N]
                                                                     events: pre_transition, pre_dispatch (a failing command refuses the step), stage_entered,
                                                                     task_done, needs_attention, stage_approved, post_dispatch (observe only). Without --repo: every repo
sdlc-orchestrator hooks remove <name> [--repo <path>]
sdlc-orchestrator hooks log [--tail N]                              the last hook runs and their exit codes
sdlc-orchestrator verify status [<dispatch-id>]                    running verify sessions, or one session and what it waits for (works without a terminal)
sdlc-orchestrator verify done <dispatch-id> [--note "<text>"]      you did the manual step a verify session asked for (a login, MFA); it continues. Interactive terminal only
sdlc-orchestrator verify pause|resume <dispatch-id>                pause a verify session at its next checkpoint, or resume it. Interactive terminal only
sdlc-orchestrator verify profile clear --repo <path>               delete the saved browser profile of a repo (refused while a verify session of it runs). Interactive terminal only
sdlc-orchestrator dispatches usage [--task <id>] [--days N]        token use and cost of finished dispatches
sdlc-orchestrator tasks edit <ref> [--title <text>] [--description <text>]
                                                                     change a task's title or description. Interactive terminal only
sdlc-orchestrator tasks stats [--repo <path>] [--days N] [--json]       time in each stage, created-to-done time, AI review and CI first-pass rates, test retries
sdlc-orchestrator assessments [--repo <path>] [--by-tier | --by-stage] [--json]  what the small model assessed for each task next to what happened; --by-tier and --by-stage compare tiers and stages
sdlc-orchestrator reviews stats [--repo <path>] [--days N] [--json]  how often a human overrules an AI review approval (is the review adding value, or rubber-stamping?)
sdlc-orchestrator autopilot enable | disable                        turn unattended runs on or off (policy.autonomy.enabled)
sdlc-orchestrator autopilot start --repo <path> [--tasks a,b] [--hours N] [--max-dispatches N] [--platform copilot|claude] [--no-engine]
                                                                     work the repo's tasks unattended; the engine does the mechanical steps in code and the agent only the judgment calls (--no-engine: agent only); decisions allowed by policy.autonomy are logged, the rest park
sdlc-orchestrator autopilot list | status [--run id] | logs [--run id] [--tail N]   runs, progress and limits spent, the runner's output
sdlc-orchestrator autopilot start --resume <run_id>                  carry on a run after a crash or reboot
sdlc-orchestrator autopilot status | stop | report [--run <run_id>]  progress, stop, or the morning report
sdlc-orchestrator evals check                                   offline check of the skill and agent eval cases against their golden artifacts
sdlc-orchestrator evals run [--case <n>] [--skill <n>] [--platform <p>] [--model <m>] [--repeat N]   run the cases through real AI sessions (costs money)
`;
