# Task kinds and bug fixes

## Task kinds
The task description starts with `Kind: <kind>.` (set by `triage-task`; a task without it is a `feature`). The kind does not add stages. `advance_task` tells each stage what the kind requires; you choose which options to offer.
- **bug.** Create it with `create_task(kind: "bug")`: the server then enforces the reproduction rules below. A production bug that cannot wait is a hotfix (`hotfix: true`, only when the human says so; it needs `ci_gate` on). Follow "Bug fixes" below. The failing reproduction test always comes first, so do not offer tests first. If the plan's fix is only a guard or a retry that hides the failure, send it back once and ask for the root cause.
- **refactor.** `advance_task` runs the tests before the change; when it stops because that baseline is red, it is not a safe refactor: tell the human. Never offer tests first. Tell the human at review that any change in observable behaviour is a blocker.
- **investigation.** No branch, no coding, no tests. Dispatch one read-only `dispatch_analysis_task` with the question and answer from its `artifact`, citing `path:line` for each claim. End with the options "turn this into a story" or "done". Do not record it as a requirement unless the human turns it into a story.
- **feature.** The default flow.

## Bug fixes (task kind bug)
The server refuses a fix until the bug is proved, so do not look for a way round it. Keep calling `advance_task`: it runs the analysis (skill `bug-reproduction`), has the failing test written, proves it red, records it (`record_bug_reproduction`) and starts a fix that is limited to the Fix Scope and cannot edit the test. Yours are:
1. When the analysis is recorded, show the human the cause and the fix scope.
2. When it stops at `needs_judgment` because the test passes already (`vacuous`) or cannot run (`broken`), show the output and offer to have the test written again.
3. If the human says the bug cannot be reproduced, ask for their reason and call `record_cannot_reproduce`. Never call it on your own because the test was hard to write. A hotfix cannot use it.
4. A hotfix also needs an approving AI review and a passing CI gate before done.
5. When the fix is coded, before the task reaches review, call `record_root_cause` with the cause and what would have caught it earlier. The lesson-mining session at review turns it into a proposed decision (with that session off or already run, the cause is parked as a learning candidate). Never write a learning yourself.
