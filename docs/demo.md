# Demo script

A 10 to 15 minute walk-through that shows the control plane working on a small, throwaway repo. It uses real AI sessions, so it spends tokens: pick a tiny change and expect a few minutes per stage. Record your own run; this file is an outline, not a recording.

## Before you record

- Make a small repo with a working test command (for example a few functions and a `npm test`). Nothing in it should matter, because the demo creates a branch and may leave it behind.
- Do the [setup](../README.md#set-up-once) first: `sdlc-orchestrator setup --repo <path>`, then `sdlc-orchestrator model show --repo <path>` to confirm the three tiers have models.
- Start a new chat and select the `sdlc-orchestrator` agent. In a second terminal run `sdlc-orchestrator ui --read-only` and open the page it prints.
- Pick a change with one clear rule, for example "add retry with backoff to the email sender, at most 3 tries".
- Redact anything on screen that you would not publish (paths, account names, tickets).

## Script

| Step | Say or run | What the audience sees | What to point out |
|---|---|---|---|
| 1. Start a task | `Work on <repo>: <the change>` | The agent creates a task and shows numbered options | The chat agent only decides the next step. It never edits files |
| 2. Analysis | Answer the prompts | A small read-only session rates difficulty and risk, possibly proposing a clearer request for you to approve | The assessment picks the model tier. No worker starts before it is recorded |
| 3. Documents | Confirm or revise | Requirement, design and plan appear as Markdown files under `~/.ai-sdlc-orchestrator/artifacts/<task>/` | Each stage reads the previous document, not the chat. Open one and edit it |
| 4. Gate | `approve the plan` | The agent asks for approval before coding on a risky plan | Try to ask for coding before approving. The server refuses |
| 5. State | `sdlc-orchestrator tasks show <task>` and the dashboard | Stage, history, documents, cost | State is on disk. Close the chat, open a new one and say `continue 1` |
| 6. Implementation | Let it run | A coding session on `story/<key>`, never `main`; the agent reports changed files, including any outside the plan | The scope check is server code |
| 7. Tests | Let it run | The server runs your test command; a failure goes back to the coder, up to the retry limit | The limit is policy, then the task waits for you |
| 8. Independent review | Accept the offered review | Lint, typecheck and a security pass, then a read-only reviewer judges the diff against the requirement | Ask for the review on a different platform or model to show a different reviewer. The result says whether it was really independent |
| 9. Human decision | Look at the branch yourself | The agent lists findings and options | Nothing is merged or pushed for you. You merge |

## Optional extras

- `sdlc-orchestrator tasks stats` shows where time went. Ask `what did this task cost?` for usage.
- A hook that refuses a step: `sdlc-orchestrator hooks add lint-first --event pre_transition --stage test --command "npm run lint"`, then show the step being refused when lint fails. Remove it afterwards with `hooks remove lint-first`.
- Cut it to a single session with `small tweak: rename X to Y in file.ts` to show the light path.

## Not for the demo

Autopilot, CI gate and PR feedback have been tried less than the core loop ([Project status](../README.md#project-status)). Leave them out unless you have tested them on your repo.
