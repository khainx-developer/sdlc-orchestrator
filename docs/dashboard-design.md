# Dashboard design (sketch)

Status: build steps 1 to 5 are done (inbox, tasks, task detail, document viewer, cost and autopilot pages, approve and answer actions; see [dashboard.md](dashboard.md)). The rest is tracked in GitHub issues. Written 2026-11-22 from a read of `src/plugins/sdlc/workflow/`, `src/plugins/sdlc/stores/` and `src/cli/`.

## Goal and non-goals

A local web page that shows what the orchestrator already knows, and lets you act on the two things that wait for a human: approvals and open questions. It does not replace the chat. Chat, session management, quota tracking, multi-device sync and mobile are out of scope.

## Where it fits

A new interface in the existing layering: `src/cli/commands/ui.ts` starts an HTTP server, `src/ui/` holds routes and the static page. It calls the same domain code as the MCP tools (`Workflow`, `dispatch-store`, `usage`), so no rule is duplicated. It adds no dependencies: `node:http` for the server, one HTML file with plain JS for the page.

```mermaid
flowchart LR
    B["Browser<br/>(or webview later)"] --> H["ui server<br/>127.0.0.1 only"]
    H --> W["Workflow service<br/>workflow.db"]
    H --> S["stores: dispatch-store, usage"]
    H --> A["artifacts/*.md"]
```

SQLite is opened by the MCP server and the UI at the same time. Reads are fine. For writes, the UI goes through `Workflow` methods so the same checks apply. Confirm WAL mode is on before shipping the action step.

## Data the pages need, and where it comes from

| Need | Source |
|---|---|
| Tasks of a repo, not yet terminal | `Workflow.listPending(project_root)`; all repos from `config.json` |
| One task: stage, flags, history, artifacts, children, change requests | `Workflow.getTask(task_id)` |
| Allowed next stages and what blocks them | `Workflow.validTransitions(task_id)` |
| Approvals waiting | `Workflow.checkGates()` also auto-approves elapsed gates, so the UI must not call it. Add a read-only `pendingGates()` that returns the `awaiting_approval` events without side effects |
| Open questions | `Workflow.openQuestions(task_id, stage)` (parsed from the stage Markdown) |
| Document text | read the file at `getTask().artifacts[].path` |
| Review history | `Workflow.reviewHistory(task_id)` |
| Unattended run log | `autonomy_log`, `autonomy_runs` |
| Dispatch status, duration | `dispatches/<id>/meta.json` via `readDispatchMeta`, `latestDispatch(task_id, kind)` |
| Cost and tokens | `stores/usage.ts` (`UsageRow`); show whether numbers are reported or lower-bound estimates |

One gap to fix first: `checkGates()` mixes a read with a write. The new read-only method is the only domain change the read-only step needs.

## Pages

1. **Inbox ("waiting on you").** Rows for: plans awaiting approval (task, waiting hours, auto-approve countdown if set), open questions (with the suggested answer), tasks with `needs_attention`, tasks parked by autopilot or by the review retry cap. Default landing page, because it answers "what do I need to do?".
2. **Tasks.** Table per repo: title, stage, flags (risky, heavy), dispatch status, cost, updated. Filter by stage. A parent task expands to its parts.
3. **Task detail.** A stage strip (requirement → design → plan → implementation → test → review) with the current stage, gate state and retry count; transition history with reasons; documents list; change requests; review cycles; dispatches with duration and cost. For a split story, the children appear as lanes with their own strip, like Altor's Plan view.
4. **Document viewer.** Renders the Markdown of one stage version, with version switcher and a link that opens the file in the editor (`vscode://file/...`). Editing stays in the editor: stage documents are plain files by design.
5. **Autopilot run.** Active or last run: deadline, dispatches used, the decision log. This is the morning report in page form.
6. **Cost.** Per task and per stage, and a total for the period. Mark estimated numbers.

## Endpoints (JSON, read-only step)

```
GET /api/inbox
GET /api/tasks?repo=&stage=
GET /api/tasks/:id                 task + transitions + validTransitions + reviewHistory
GET /api/tasks/:id/documents/:stage?version=
GET /api/dispatches/:id
GET /api/autopilot/runs/latest
GET /api/usage?task=&since=
```

The page polls `/api/inbox` and the open task every few seconds. No websockets in the first version.

## Actions (second step)

```
POST /api/tasks/:id/approve        { stage }                    -> Workflow.approve(id, stage, "ui:<user>")
POST /api/tasks/:id/answers        { stage, answers, accept_suggested } -> Workflow.answerQuestions(...)
```

Approval goes through `approve`, so a revised document still voids an older approval and `approved_by` records that a human did it in the UI. Transitions are not exposed at first: stage moves stay with the orchestrator, which owns the sequencing and the retry rules. Add them only if a real need appears.

## Security

- Bind to `127.0.0.1`, random port by default, print the URL.
- The task data holds code and ticket text, so no remote access in this design.
- Writes need a per-start token (printed in the URL) and a same-origin check, so another web page in your browser cannot post to the local port.
- Document paths are resolved from the database, never from a request path.

## Build order

1. `pendingGates()` read-only method plus a test.
2. `ui` command, server, `/api/inbox`, `/api/tasks`, and the Inbox and Tasks pages.
3. Task detail and document viewer.
4. Cost and autopilot pages.
5. Approve and answer actions, with tests that a stale approval is rejected the same way as through MCP.
6. Optional: a VS Code / Cursor webview that loads the same page.

## Open questions

- One page for all repos or a repo switcher? Suggest a switcher, defaulting to the repo of the current directory.
- Is the SQLite file safe to read while the MCP server writes? Check the journal mode and add `busy_timeout` on the UI connection.
- Should the UI be allowed to approve a gate for a task enrolled in a live autopilot run? The autonomy guard only covers `autonomous:` approvals; decide whether a human approval mid-run is fine (probably yes).
