# Troubleshooting

## First run

| Symptom | Cause and fix |
|---|---|
| The agent is not in the list | Run `sdlc-orchestrator install --target <tool>`, then open a **new** chat. An old chat does not see a new agent |
| A dispatch is refused with a message about a model | No model applies (`require_model` is on by default, so nothing runs on a CLI's own default). Run `sdlc-orchestrator model show --repo <path>`: define the tier groups with `groups add small|medium|large <platform>:<model>`, or set `config set model <name> --repo <path>` or `config set platforms.<id>.model <name>`. See [configuration.md](configuration.md) (Model tiers) |
| The setup wizard did not offer default model groups | It offers the small, medium and large groups once, on a machine with no groups. Add them later with `groups add small|medium|large ...` |
| A dispatch fails at once | The worker CLI is not installed or not signed in. Run it by hand once. `sdlc-orchestrator config show` shows which platform the work goes to |
| The Test stage fails at once | No test command was found. Set it: `config set test_command "<command>" --repo <path>`. A repo with more than one project needs it |
| A task says `needs_attention` | Tests, review, CI or PR feedback ran out of retries. Read the findings and tell the agent what to do |

## Everything else

| Symptom | Cause and fix |
|---|---|
| Agent says it has no tools / can't find the orchestrator | Reload the window, open "MCP: List Servers", start the servers (`workflow-state` and `dispatch` are built here; the Atlassian and GitHub servers are optional). Start a **new** chat after changing the prompt (old chats keep the old one) |
| "GitHub Copilot CLI was not found" or `UnsupportedWindowsCommandValue` | The Copilot CLI isn't installed, or only VS Code's `copilot-shim` is on PATH. Install it (`npm install -g @github/copilot`) and run `copilot` once. The dispatcher launches the real binary on Windows |
| Worker session says "Skipped workspace MCP servers ... not trusted" | Harmless warning. Trust the folder in the CLI if the worker needs repo-level MCP servers |
| Cursor Agent: "Workspace Trust Required" / exits 1 on analysis | Headless `cursor-agent` needs `--trust`. The Cursor adapter always passes it. If you still see the error, run `npm run build` and reload MCP |
| Agent says "still running" and stops | Say `check status`. A stage takes 1 to 5 minutes. Past that, the agent reports the elapsed time and offers to cancel and retry; `dispatch_timeout_minutes` (default 30, lower it in `config.json` if stages are quick) kills a session that runs too long and marks it failed |
| A worker on Windows (for example Cursor) reports "Can't find Bash" and cannot run builds or tests | The first `bash` on PATH is the WSL launcher in `WindowsApps`, which fails without a WSL distribution. Local dispatches now put Git Bash first on the worker's PATH (found through `CLAUDE_CODE_GIT_BASH_PATH`, `git.exe` on PATH, or the default Git for Windows folders). Install Git for Windows if none is found. Container runs are not changed |
| `spawn ENAMETOOLONG` on Windows | The prompt was too long for a command line. Prompts over 8,000 characters are passed as a file. If you still see it, run `npm run build` and reload your tool |
| A story is missing from "what's open?" | Check `node dist/cli/index.js tasks list`; make sure the repo is registered (`repos list`) |
| `Model "x" is not available` | The name is not valid for that platform's CLI. Fix the member in its group (`groups add <tier> <platform>:<model>` replaces it) or `config set platforms.<id>.model <name>` (in Copilot CLI, `/model` lists the names) |
| Dispatch failed for another reason | Read `~/.ai-sdlc-orchestrator/dispatches/<id>/meta.json` (`error`, `stderr_tail`, `output`) |
| Changes to the code have no effect | Run `npm run build`, then reload your tool (the servers run from `dist/`) |
| A step is refused with `hook '<name>' (...) refused this step` | A [hook](hooks.md) failed. The message has its exit code and last output; `sdlc-orchestrator hooks log` has more. Fix the cause, or `hooks remove <name>` |
| `internal error: no such column: ...` (for example `pr_number`) | The database was made by an older version. Start any `sdlc-orchestrator` command or the workflow server once with this version: it adds the missing columns on start and keeps every row. An old `ci_cycles` table is rebuilt; its old rows show an empty CI `state`. Do not edit `workflow.db` by hand. The read-only dashboard does not migrate, so start a writer first |
| `EPERM`, `EACCES` or `EBUSY` on Windows when a file such as `policy.json` or a learnings page is saved | Another process (a second server, the CLI or an antivirus scan) had the file open at that moment. Saves now wait and retry the final rename for up to about 4 seconds, then fail with the original error. If you still see it, close the program that holds the file open |
| `run_tests` or `get_dispatch_result` says `process lost: dispatch server restarted or child died before reporting` | The dispatch server restarted, or the process died, before it reported. Run the tests or the dispatch again. A test run is tracked as running until its result is saved, so a finished one is not mistaken for lost |
