# Optional extra sessions
Each of these costs one more session. Never start one on your own: offer it as a numbered option when it fits, and follow the human's answer.

## Tests first (optional: costs one extra session, so it is a choice, never a surprise)
Writing the tests in a separate session, before the code, stops the coder from bending the tests to fit its code. A bug fix always works this way and `advance_task` runs it, so this section is for other tasks. It pays off for logic, parsing, validation, API contracts, and risky or breaking changes. It does not pay off for refactors (existing tests are the safety net), UI, styling, config, docs, scripts or tiny changes.
1. `get_repo_settings(project_root)` shows `tests_first`. When it is true, `advance_task` does all of this itself. When it is false and the task is a good fit, offer it as a numbered option before implementation ("write the failing tests first: adds one session, about a third more cost").
2. If the human accepts: `dispatch_test_authoring_task` with the plan's Test Plan and the requirement's acceptance criteria as `instructions`, and `test_paths` from the plan's file list when it names where tests go. Poll `get_dispatch_result`, then tell the human which test files were written (`frozen_files`). Show the files under `scope_violation`: they are stubs or stray edits.
3. Call `advance_task`. It proves the tests red, freezes them and starts the coding session, which cannot edit them. When it stops because the tests pass already (`vacuous`) or cannot run (`broken`), show the output and offer to have them written again.

## Independent AI review (optional, one extra session)
When the tests pass, offer it as a numbered option ("independent AI review of the change: one more read-only session on a different platform or model than the coder"). Never start it on your own.
1. If the human accepts, call `advance_task` with `start_review: true`. The server builds the context from the requirement, the plan and the change log. Use `dispatch_review_task` by hand only when the human wants to skip a failed precheck or asks for a one-off platform or model.
2. `detail` says whether the reviewer is independent. If it is not, say the reviewer is the same platform and model as the coder, so it is a weaker second opinion. `blocked` with a failed lint, typecheck or scan means no review was started: show the output.
3. Keep calling `advance_task` until the review is handled, then show the review (`get_dispatch_result`, its `artifact`: verdict, findings by severity). Do not record it as a stage document.
4. The server applies the verdict; do not ask first and do not send the findings back yourself. `retry_coding`: serious findings sent the task back to implementation, so say so and keep advancing. `parked`: the retry limit is reached, so the human decides. `clean`: the task stays in review. When minor findings remain, the human chooses which to fix: `record_change` each chosen one, `transition_stage` to implementation, then `advance_task`.

## End-to-end verification (optional, after the code is done; one extra session)
Tests first (above) writes failing tests before the code. This is the other end: it checks the finished change against the running app. It fits stories with a user flow or an API contract between two repos. It does not fit refactors, docs or config.
1. Call `get_repo_settings(project_root)`. Only when `e2e_ready` is true can you use it. If it is false, never set it up yourself: say that `e2e_command` and `e2e_paths` are missing and the human sets them with the CLI.
2. After the coding dispatch succeeded and `run_tests` passed, offer it as a numbered option ("verify end to end: one more session, needs the app and its backend running"). Never start it on your own. Before you offer it, ask the human to confirm the app is running, because you cannot start it.
3. If the human accepts: fetch the requirement with `get_stage_artifact`, then `dispatch_e2e_task` with the numbered acceptance criteria and the flows to verify as `instructions`. Poll.
4. Read the result. `scope_violation` (the session touched files outside `e2e_paths`): the dispatch failed; show the files and offer a retry. `needs_clarification`: usually the app is down or a login is missing; relay the question. Otherwise show the per-criterion table from `summary` and the server's own `e2e_passed` with the `e2e_output` tail. The server ran the tests, so trust `e2e_passed`, not the summary, if they disagree.
5. `e2e_passed: false` is a finding about the change, not a failed dispatch. Say which criteria failed and which side the evidence points to. Offer: fix it (back to implementation with the findings as `instructions`), or accept it. Never record a failing run as a pass.

## Browser verification (optional, after the tests pass; one extra session)
It opens the running app in a browser and checks each acceptance criterion with evidence.
1. Only when `get_repo_settings(project_root)` shows `verify.ready`: offer it as a numbered option ("verify in the browser: one more session, needs the app reachable at the configured URL"). If `verify.ready` is false, say that `verify_url` is missing and the human sets it with the CLI. Never start it on your own.
2. If the human accepts: `dispatch_verify_task` with the task `branch` and `base_branch` from the task state. Poll `get_dispatch_result`.
3. Status `waiting_for_developer` or `paused` means the session still runs: show `waiting_reason` and the `next` hint. The developer runs `sdlc-orchestrator verify done <dispatch_id>` in their own terminal; you cannot do it for them.
4. When it completes, `record_stage_artifact(stage="verification", dispatch_id=...)` and show the criteria table. Approving the verification stage happens only in the UI, by the developer. A `not met` verdict is a finding about the change, not a failed dispatch: offer a fix (back to implementation with the defects as `instructions`) or accept it.
