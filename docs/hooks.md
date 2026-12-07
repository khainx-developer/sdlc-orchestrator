# Hooks

Commands you choose, run by the server at workflow events. Use them to run a check before a step, or to tell another system after one. Because the **server** runs them, they behave the same whether the chat and workers are Claude Code, Copilot or Cursor.

Hooks are optional and off until you add one.

## Events

| Event | When | Can refuse? | `stages` matches |
|---|---|---|---|
| `pre_transition` | Before a task moves to another stage, after the policy checks passed. Not for a move to `cancelled`: a hook cannot trap a task | Yes | the stage it moves **to** |
| `pre_dispatch` | Before a worker session starts (and before any budget is spent) | Yes | the dispatch kind: `analysis`, `coding`, `test-authoring`, `e2e` |
| `stage_entered` | After a task entered a stage | No | the stage entered |
| `task_done` | After a task reached `done` | No | `done` |
| `needs_attention` | After a task was flagged `needs_attention` | No | the stage it is in |
| `stage_approved` | After a human approved a gated stage | No | the stage approved |
| `post_dispatch` | After a worker session finished and its checks ran | No | the dispatch kind |

A `pre_*` hook **fails closed**: a non-zero exit, a timeout or a command that cannot start refuses the step, and nothing is written. The refusal names the hook and shows its last output, so the orchestrator can tell you why. The other events run in the background and never change the outcome; a failure is only logged. Hooks of one event run in order, global ones first, and the first refusal stops the rest.

## Add, list, remove

Only the CLI changes hooks. The chat agent can read them (`get_config`) but cannot add or change one.

```
sdlc-orchestrator hooks add lint-before-test --event pre_transition --stage test --command "npm run lint" --repo D:/work/App
sdlc-orchestrator hooks add notify-done --event task_done --command "node scripts/notify.js"      # no --repo: every repo
sdlc-orchestrator hooks list [--repo <path>]
sdlc-orchestrator hooks remove lint-before-test --repo D:/work/App
sdlc-orchestrator hooks log [--tail N]
```

| Option | Meaning |
|---|---|
| `<name>` | 1 to 40 letters, digits, `-` or `_`; unique within its scope |
| `--event` | One of the events above |
| `--command` | A shell command, run in the repo's folder |
| `--stage a,b` | Only for these stages (or dispatch kinds). Default: all |
| `--timeout N` | Seconds, 1 to 600, default 30 |
| `--repo` | The repo (must be registered). Without it the hook applies to every repo |

They are stored in `config.json` (`hooks` globally and under `projects.<root>.hooks`), and applied from the next event: no reload.

## What a hook receives

The event as JSON on stdin, and the same ids as environment variables: `SDLC_EVENT`, `SDLC_HOOK_NAME`, `SDLC_PROJECT_ROOT`, `SDLC_TASK_ID`, `SDLC_STAGE`, `SDLC_FROM_STAGE`, `SDLC_TO_STAGE`, `SDLC_DISPATCH_ID`, `SDLC_PLATFORM`, `SDLC_STATUS`. Only the ones that apply to the event are set. The JSON also has `reason`, `needs_attention` and `exit_code` where they apply.

The payload holds ids, stages and statuses only. It never holds the task title, ticket text or document text, which are untrusted.

## The log

Every run is appended to `hooks-log.jsonl` in the data folder: time, hook, event, task, exit code, duration and the last 500 characters of output. Output is redacted with the same patterns as prompts (including `redact_extra`) before it is logged or shown.

## Rules

- A hook is a command **you** configured, run with your account's rights. Treat adding one like adding a script to your shell profile. Hooks are never read from a repo file, a ticket or a worker's output.
- A hook can only say no. It cannot approve a gate, skip a stage or change a task, so it cannot weaken a server check.
- Hooks run only on workflow events. Reading state (`tasks show`, the dashboard) never runs one.
- Not here yet: hooks inside the worker AI session (for example Claude Code's `PreToolUse`). See [BACKLOG.md](../BACKLOG.md).
