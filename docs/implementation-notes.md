# Implementation notes

Why some code does what it does. The source has no comments (`no-comments.test.ts`), so reasons that are not obvious from a name live here. Plain statements, grouped by area.

## Running worker sessions

- **Windows shims.** A worker CLI that is a `.cmd` shim runs through `cmd.exe`, where a multi-line argument cannot be quoted safely. The prompt then goes through a file, not an argument (`dispatch/start.ts`).
- **Two roots.** The repo root named on the call identifies the repo in `config.json`, in budgets and in dispatch records. The work folder (a worktree, when there is one) is where the session runs and where its changes are judged.
- **Process identity.** A pid alone can be reused. A record keeps the process start time, and a pid whose start time differs is a different process (`ai-runtime-adapter/runtime/process.ts`). On Linux the start time is field 22 of `/proc/<pid>/stat`; the command name in field 2 may contain spaces, so the line is read after its last `)`. A signal check that fails with `EPERM` means the process exists but belongs to someone else, so it counts as alive.
- **Who finishes a record.** A session this server started finishes its own record from its close handler. Cancelling one only sets the error and kills the process. A record of a session started by an earlier server process is settled on read: if the owning process is gone and never wrote a result (the server restarted mid-run), or its pid now belongs to another process, the record is marked failed (`dispatch/control.ts`).
- **Quiet is a hint.** Some CLIs print once at the end, so `quiet_seconds` is shown as a hint, never as proof of a hang.
- **Sparse checkout.** A later session of the same task may target other folders, so an existing sparse worktree is widened when a session needs more. Patterns are reduced to whole folders: a wildcard keeps the folder before it, and a name that looks like a file keeps its folder. A new sparse worktree reads the tree into its still empty index and working copy so only the sparse set is checked out.
- **A read-only session that changed files.** When the platform could not, or did not, keep a session read-only, the changed files are recorded as a read-only violation and the result is rejected (`dispatch/verify.ts`, `dispatch/pipeline.ts`).

## Text from outside

- **Tool output can carry secrets.** A tool such as an audit or a linter may quote a token it found, so its output is redacted before it is stored or returned, never passed on raw (`dispatch/precheck.ts`).
- **Database comments and defaults.** A column comment or a default value can carry a connection string. A structure report is redacted before it is shown or saved (`workflow/db-schema.ts`).
- **A failed redaction withholds the text.** If a hook's output cannot be redacted (a bad `redact_extra` pattern), the output is replaced by a fixed message. The server does not crash and the text is not shown (`stores/hooks.ts`).
- **The redaction scan** skips binary files (a zero byte) and files that were deleted or cannot be read, and counts them as skipped (`config/redact.ts`).

## State and storage

- **Files before rows.** A stage document is written to disk first and its row second. A crash between the two leaves the old row intact and the next start retries the move (`workflow/open.ts`).
- **Older databases.** The `content` column of stage artifacts stays an empty string on insert because databases created before documents became files still declare it `NOT NULL`.
- **Read-only connections.** A read-only connection (the dashboard uses one) cannot alter tables. Code that adds a column or migrates a table skips itself on such a connection (`workflow/candidates.ts`).
- **Policy file.** The policy file is created before it is locked, so the lock always has a file to hold (`workflow/policy.ts`).
- **A revised document invalidates an approval.** An approval older than the latest version of its document does not count (`workflow/gates.ts`).
- **Open questions.** Ids (`Q1`, `Q2`) are stable once written into the document and are never reused. The block of the document that holds the questions is replaced as a range when they change. The older `Open Questions: [ ... ]` template is still read. A continuation line without a label is ignored (`workflow/questions.ts`).

## Workflow rules

- **A hotfix never skips the CI gate.** So the gate must be configured for the repo before a hotfix can be created (`workflow/tasks.ts`).
- **CI states.** `no_checks` (the PR has no checks) and `no_required_checks` (checks exist, but none is required and none is named in `ci_required_checks`) both count as never passed (`workflow/ci-gate.ts`).
- **A refused duplicate keeps the note.** When a bug's memory candidate is refused as a duplicate, the note stays on the task (`workflow/bug.ts`). The dispatch record keeps the frozen test files.
- **Split parents.** In an autonomous run a split parent is an overview: its children are worked, not the parent. A task whose dispatch is still running is left for the runner's next check (`workflow/autonomy.ts`).
- **Autopilot turns.** A turn is never left running behind the loop: the round waits for every turn to settle. A task parked by an earlier turn of the same round is skipped. Consecutive turns where the agent CLI could not even start are counted, and the run stops after 2 in a row with the reason `agent_unavailable` (`autopilot/loop.ts`).
- **Evals run one case at a time** so cost and CLI load stay predictable (`evals/run.ts`).
- **An approval covers an artifact version, not a moment.** `approvals.artifact_version` holds the newest version of the stage document when the approval was given, and `isApproved` (`workflow/gates.ts`) compares versions. A comparison of timestamps let a revision written in the same millisecond as the approval leave it valid. Approvals from before the column existed have no version and still use the timestamp rule.

## Knowledge

- **The generated index is not a source.** The index page and files whose names start with `_` or live under `.meta/` are not read as facts (`stores/knowledge-index.ts`).
- **Citation checks.** A statement that something was not found has nothing to cite and is exempt. A cited file's own path counts as naming it. Only module pages follow the module template; other page types have their own headings, so the module check skips them (`knowledge/module-check.ts`). In claims, `###` subsections stay in their `##` section (`knowledge/claims.ts`).
