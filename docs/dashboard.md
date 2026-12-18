# Dashboard

A local web page over the workflow data. It shows what waits on you and where every task stands, and lets you do the two things only a human can: approve a waiting gate and answer open questions. Chat stays in your AI tool; the dashboard does not replace it.

```
sdlc-orchestrator ui [--port N] [--open] [--read-only]
```

It prints a URL such as `http://127.0.0.1:52341/#token=...`. Open that exact URL: the token after `#` is what allows approving and answering, and the page removes it from the address bar at once. Without it (or with `--read-only`) the page only shows. `--port 0` (the default) picks a free port. `--open` opens the page in your browser. Ctrl+C stops it. If there is no workflow data yet, it says so and exits.

## Pages

- **Inbox.** Approvals waiting (with how long, and the auto-approve time if set), open questions in the current stage's document with their suggested answers, tasks flagged as needing attention, and tasks an unattended run parked. Below them, **In progress** lists every other unfinished task, so a quiet inbox still shows what is going on (and says "Nothing is waiting on you").
- **Tasks.** Every task that is not finished: stage, flags (attention, running, parked), repo, last update. Click one for its detail page.
- **Task detail.** A stage strip (done, current, to come), the branch, flags, the approval waiting on it, the last dispatch's outcome and the allowed next stages with what blocks them. Below: the documents (each with its number of versions), the parts of a split story with their own strips, change requests, review cycles with their findings, and the transition history.
- **Document viewer.** One stage document as rendered Markdown, with a version switcher and an "open in editor" link (`vscode://file/...`). Editing stays in your editor; the page never writes.
- **Process.** The numbers of `tasks stats`: tasks done and open, created-to-done time, hours in each stage, and how often the AI review and CI passed the first time, for all time, the last 7 days or the last 30. It follows the repo picker.
- **Cost.** Tokens, cost and time of finished AI sessions: a total, then by task (click one for its page), by kind of session and by platform, for all time, the last 7 days or the last 30. Numbers the AI CLI reported are marked exact; the rest are estimates and a lower bound, and cost shows `n/a` where the platform reports none. A task page shows its own line, and its budget status when a budget is set.
- **Autopilot.** An unattended run, newest by default with a selector for earlier ones: live or ended (and why), deadline, sessions and agent turns used against their limits, task counts by outcome, then each task's outcome with what the run decided, anything it parked with the question and the answer it would have chosen, and the decision log. It is the morning report in page form.
- A repo selector at the top limits both pages to one repo. The page refreshes every 5 seconds.

## Approving and answering

On a task's page, when a gate is waiting, **Approve** names the version you will approve and asks to confirm; **Read it first** opens the document. Open questions show as a form with the document's suggested answers: tick "use the suggestion" or type your own, then **Record answers**. Answers become a new document version (answered questions move to Decisions), tagged `ui-answers`. Approvals are recorded as `ui:<your OS user>`.

The rules are the domain's, not the page's:
- **Only what is waiting.** An approval is accepted only for a gate that is open right now for that task's current stage. Anything else is refused with 409.
- **Only what you read.** Both actions carry the document version the page showed. If the document was revised since (by a session, by you in the editor, by an answer), the request is refused with 409 and nothing is recorded, so you never approve or answer text you did not see.
- **Same record as the chat.** An approval lands in the same table as `approve_stage`, so the gate opens the same way, and a later revision still voids it. A task in a live unattended run can be approved by you; the run's own guard only covers `autonomous:` approvals.
- **Not exposed.** Moving a task between stages, unparking, cancelling and editing documents. They stay with the orchestrator and your editor.

## What it guarantees

- **Reads cannot write.** Everything on the pages goes through a read-only database connection, so SQLite itself refuses a write. The two actions use a separate, writable connection that is only opened when one of them is used. `--read-only` turns the actions off: the server then answers 405 to every non-GET.
- **Local only.** It listens on `127.0.0.1` and rejects any request whose `Host` header is not a loopback name, which blocks a web page that points its own DNS name at your machine.
- **Writes need three things.** The per-start token (random, new on every start, compared in constant time), an `Origin` header equal to the server's own address, and `Content-Type: application/json`. A web page in your browser cannot send the token, its `Origin` is not ours, and a cross-site form cannot set that content type. The token travels in the URL fragment, which the browser never sends to a server or writes to a log, and it is never in the page or in any API answer. Bodies over 64 KB are refused.
- **No rules of its own.** Every answer comes from a `Workflow` method (`inbox`, `listTasks`, `taskView`, `costView`, `approveWaiting`, `answerQuestions`), the same code the MCP tools use. `pendingGates()` lists waiting approvals without auto-approving them, unlike `checkGates()`.
- **Text is data.** Ticket and document text reaches the page as text, never as HTML. The Markdown renderer builds elements one by one and has no way to insert raw HTML or links from the document.

## Endpoints

```
GET /                      the page
GET /api/repos             repos that have tasks
GET /api/inbox?repo=       approvals, questions, attention, parked
GET /api/tasks?repo=&stage=&all=1
GET /api/tasks/:id         task view: task, stages, transitions, reviews, gate, documents, last dispatch
GET /api/tasks/:id/documents/:stage?version=   one document with its text and the list of versions
GET /api/usage?days=       totals and rows by task, kind and platform
GET /api/autopilot/runs    recent runs
GET /api/autopilot/runs/:id|latest   one run: report, limits, live flag, decision log (runner ticks left out)

GET /api/session           whether actions are on (never the token)
POST /api/tasks/:id/approve   { stage, version }
POST /api/tasks/:id/answers   { stage, version, answers: [{id, answer}], accept_suggested: [ids] }
```

The document is found through the database (task, stage, version), never from a path in the request. The two POST routes are the only writes. See [dashboard-design.md](dashboard-design.md).

## Inside VS Code or Cursor

The page works in an editor panel today, with no extension and no second server. Start the dashboard read-only, then open the printed address in the editor's built-in browser:

```
sdlc-orchestrator ui --read-only
```

In VS Code or Cursor run the command **Simple Browser: Show** and paste the `http://127.0.0.1:<port>/` address. The panel shows the same data as the browser, and read-only mode means it cannot approve or answer anything. The server sends no frame-blocking header and loads nothing from another site; a test pins both.

A packaged extension with its own webview (a `.vsix`) is not built. It would add a second package with `@types/vscode` as a build dependency and a publish step, which [AGENTS.md](../AGENTS.md) says to approve first. Build it only if the Simple Browser route proves too clumsy.
