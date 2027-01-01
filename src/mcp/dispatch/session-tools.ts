import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { startTestAuthoringSession } from "../../plugins/sdlc/dispatch/test-authoring-session.js";
import { startAnalysisSession } from "../../plugins/sdlc/dispatch/analysis-session.js";
import { startVerify, type VerifyReader } from "../../plugins/sdlc/dispatch/verify-session.js";
import { startReview } from "../../plugins/sdlc/dispatch/review-session.js";
import { removeWorktree } from "../../plugins/sdlc/dispatch/checkout.js";
import { factoryClient } from "../../plugins/sdlc/dispatch/factory-client.js";
import { fromExecutionRecord } from "../../plugins/sdlc/stores/dispatch-record.js";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { dataDir } from "../../shared/paths.js";
import { Workflow } from "../../plugins/sdlc/workflow/service.js";
import { repoSettingsView } from "../../plugins/sdlc/dispatch/repo-settings-view.js";
import { startE2eSession } from "../../plugins/sdlc/dispatch/e2e-session.js";
import { startTestRun } from "../../plugins/sdlc/dispatch/test-run.js";
import { dispatchResultView } from "../../plugins/sdlc/dispatch/result-view.js";
import { usageReport } from "../../plugins/sdlc/stores/usage-report.js";
import { dispatchCodingTask, assessTask } from "../../plugins/sdlc/engine/wire.js";
import { run, overrideBudgetArg, baseArg, platformArg } from "./shared.js";

let reader: Workflow | null = null;
function workflowReader(): Workflow | null {
  if (!reader) { if (!existsSync(join(dataDir(), "workflow.db"))) return null; reader = new Workflow(undefined, { readOnly: true }); }
  return reader;
}

const noRequirements: VerifyReader = { verifyContext: () => { throw new Error("no requirement with acceptance criteria for this task"); } };

export function registerSessionTools(server: McpServer): void {
  server.tool(
    "assess_task",
    "Assess a task before any session is started for it. A small model rates the task read-only and the server records the result (difficulty, risk, suggested_tier); until a result is recorded, every other dispatch tool refuses the task. The first call starts the assessment session and returns status \"pending\" with its dispatch_id; call again until status is \"assessed\", \"unparsed\" or \"failed\" (the last two send the task to the full route; the task is not blocked). Safe to repeat: it never starts a second assessment. advance_task does this for you.",
    { task_id: z.string() },
    (a) => run(() => assessTask(workflowReader(), a.task_id)),
  );

  server.tool(
    "dispatch_analysis_task",
    "Start a READ-ONLY session on the chosen AI platform running a stage skill (requirement-analysis, task-breakdown, design-analysis, plan-creation). Knowledge pages: when the user names a folder or module, dispatch a worker with skill module-analysis (or conventions, domain-rules, decision-mining), task_id and stage \"knowledge\", and the folder in instructions; never survey the repository on your own initiative. Returns a dispatch_id immediately; poll get_dispatch_result. The result's `artifact` field is the clean stage document; store it with record_stage_artifact(dispatch_id=...) rather than copying the text (skill_version and platform are recorded from the dispatch).",
    {
      task_id: z.string(), project_root: z.string(), stage: z.string().optional().describe("informational only (the workflow stage this call belongs to); the server does not need it"), skill: z.string(), instructions: z.string(),
      additional_read_roots: z.array(z.string()).optional(), platform: platformArg, override_budget: overrideBudgetArg, model: z.string().optional().describe("one-off override of projects.<root>.model and platforms.<id>.model"),
    },
    (a) => run(() => startAnalysisSession({ ...a, platform: a.platform ?? undefined }))
  );
  
  server.tool(
    "dispatch_review_task",
    "Start the independent AI review of a finished task branch by hand: a READ-ONLY session, on another platform or model than the coder where possible, that judges the diff against the requirement and plan. Normally use advance_task (start_review: true), which builds the context; call this only for skip_precheck or a one-off platform or model. Only after the human accepted the offer (it costs one session). First the repo's lint, typecheck, dependency audit, static analysis and the forbidden-shape scan (shape_check) run on the branch; if one fails the call returns status \"precheck_failed\" with the output and NO review is started: show it and send the task back to implementation. Returns a dispatch_id; poll get_dispatch_result, whose `artifact` is the review: show it, do NOT record it as a stage document. `independent` says whether the reviewer differs from the coder; if not, tell the human. advance_task (or handle_review_result) then applies the verdict.",
    {
      task_id: z.string(), project_root: z.string(), branch: z.string().describe("use `branch` from get_task_state"),
      base_branch: z.string().optional().describe("branch the change is measured against; default main, else master"),
      context: z.string().describe("the requirement's acceptance criteria and the plan's steps and Test Plan (fetch with get_stage_artifact)"),
      acceptance_criteria: z.array(z.string()).optional().describe("the criteria as separate items, when the requirement's list cannot be read out of `context` (normally omit: they are taken from its Acceptance Criteria section)"),
      skip_precheck: z.boolean().optional().describe("only after the human agreed: start the AI review even though lint or typecheck fails, or cannot run here"),
      additional_read_roots: z.array(z.string()).optional(), platform: platformArg, override_budget: overrideBudgetArg,
      model: z.string().optional().describe("a model different from the coder's also counts as independent when the platform is the same"),
    },
    (a) => run(() => startReview({ ...a, platform: a.platform ?? undefined })),
  );
  
  server.tool(
    "dispatch_verify_task",
    "Start a browser verification session of an IMPLEMENTED task branch: a read-only worker opens verify_url, checks each acceptance criterion and writes the verification document with evidence. Offer it as a numbered option after tests pass when get_repo_settings shows verify.ready; never run it silently, and never in autopilot. Any changed file or commit fails the dispatch. Status waiting_for_developer means a login or another manual step: only the developer can finish it, with `sdlc-orchestrator verify done <dispatch_id>` in a terminal. Returns a dispatch_id; poll get_dispatch_result. When completed, store the document with record_stage_artifact(stage=\"verification\", dispatch_id=...); the developer approves it in the UI.",
    {
      task_id: z.string(), project_root: z.string(), branch: z.string().describe("use `branch` from get_task_state; it must already exist"),
      base_branch: baseArg, platform: platformArg, model: z.string().optional(), override_budget: overrideBudgetArg,
    },
    (a) => run(() => startVerify({ ...a, base_branch: a.base_branch ?? undefined, platform: a.platform ?? undefined, reader: workflowReader() ?? noRequirements }))
  );

  server.tool(
    "get_repo_settings",
    "Settings of a repo; read once before implementation. e2e_ready and `verify.ready`: dispatch_e2e_task or dispatch_verify_task can be offered. tests_first: failing tests are written first by a separate session. scope_check (off | warn | fail) and scope_allow: files outside the plan's scope. shape_check (off | warn | fail): forbidden C# shapes, checked before the AI review. The test command. `ticket_source` (jira | github): fetch a ticket from that tracker only. `features`: which lifecycle options are on and what is still missing; never offer a step whose option is off. `models` and `model_groups`: the model or group each role uses and where that comes from. `roles_without_model`: roles whose sessions run on the AI CLI's own default model (refused unless require_model is false): tell the human before dispatching for one.",
    { project_root: z.string() },
    (a) => run(() => repoSettingsView(a.project_root))
  );
  
  server.tool(
    "dispatch_test_authoring_task",
    "Start a read+write session that writes ONLY the failing tests for a task, before any production code exists (the optional tests-first step). Same branch rules as dispatch_coding_task. When it completes, `frozen_files` lists the test files; then call advance_task, which proves them red, freezes them and starts the coding session. Returns a dispatch_id; poll get_dispatch_result.",
    {
      task_id: z.string(), project_root: z.string(), branch: z.string().describe("use `branch` from get_task_state"),
      instructions: z.string().describe("the plan's Test Plan and the requirement's acceptance criteria; the repo's test conventions are found by the session itself"),
      base_branch: baseArg,
      test_paths: z.array(z.string()).optional().describe("where tests belong (files, dirs or globs). Files written elsewhere are reported as scope_violation; those inside become the frozen set"),
      additional_read_roots: z.array(z.string()).optional(), platform: platformArg, override_budget: overrideBudgetArg, model: z.string().optional().describe("a smaller model is usually enough for this step"),
    },
    (a) => run(() => startTestAuthoringSession(a))
  );

  server.tool(
    "dispatch_e2e_task",
    "Start a read+write session that verifies an IMPLEMENTED change end to end: it writes e2e tests for the acceptance criteria, runs them against the running stack, and reports per criterion. Use it after the code is done (not instead of tests-first, which writes failing tests before the code). Needs the repo's e2e_command and e2e_paths (config set); refuses without them. The session may only write inside e2e_paths: anything else fails the dispatch (scope_violation, scope_check fail). After a clean session the SERVER runs e2e_command itself: the result has e2e_passed, e2e_exit_code and an e2e_output tail, so do not trust the agent's own claim. e2e_passed=false is a finding about the change, not a failed dispatch: show the human the per-criterion table from `summary` and the output tail. The app and its backend must already be running; the session is told to stop and ask rather than fake a result. Same branch and worktree rules as dispatch_coding_task. Returns a dispatch_id immediately; poll get_dispatch_result.",
    {
      task_id: z.string(), project_root: z.string(), branch: z.string().describe("use `branch` from get_task_state"),
      instructions: z.string().describe("the requirement's acceptance criteria (numbered) and the flows to verify; the repo's own e2e conventions are found by the session itself"),
      base_branch: baseArg,
      additional_read_roots: z.array(z.string()).optional(), platform: platformArg, override_budget: overrideBudgetArg, model: z.string().optional(),
    },
    (a) => run(() => startE2eSession(a))
  );

  server.tool(
    "dispatch_coding_task",
    "Start a read+write coding session on the task's branch (created if missing; never main). `target_files` is the allowed scope: files touched outside it come back as scope_violation (a warning unless scope_check is fail). frozen_from_dispatch freezes the tests of a test-writing step: editing one fails the dispatch. For a bug the server refuses until the reproduction is recorded, freezes that test itself, requires target_files and forces scope_check to fail. spec_wrong + spec_issue in the result means the plan itself is wrong: hand it to report_spec_wrong, do not retry. Returns a dispatch_id; poll get_dispatch_result.",
    {
      task_id: z.string(), project_root: z.string(), stage: z.string().optional().describe("informational only (the workflow stage this call belongs to); the server does not need it"), branch: z.string().describe("use `branch` from get_task_state (named by branch_pattern in config.json, default story/{key}); if get_task_state shows branch_error, report it instead of dispatching"),
      instructions: z.string(), target_files: z.array(z.string()).optional().describe("the plan's 'Files touched': files, directories or globs this session may change"),
      additional_read_roots: z.array(z.string()).optional(),
      base_branch: baseArg,
      frozen_from_dispatch: z.string().optional().describe("dispatch_id of a completed dispatch_test_authoring_task of this task; its test files are frozen"),
      platform: platformArg, override_budget: overrideBudgetArg, model: z.string().optional(),
    },
    (a) => run(() => dispatchCodingTask(workflowReader(), a))
  );
  
  server.tool(
    "run_tests", "Run the repo's test command (config.json projects.<root>.test_command, else auto-detected). Returns a dispatch_id; result has passed + output tail + duration_ms. With expect_fail=true (after a test-authoring step) the result also has `verdict`: red = the tests ran and failed (what you want before the code exists), vacuous = they passed so they check nothing new, broken = the suite could not run (import/compile error, nothing collected). Heuristic on the output: show it to the human, do not decide alone.",
    { task_id: z.string(), project_root: z.string(), expect_fail: z.boolean().optional() },
    (a) => run(() => startTestRun(a.task_id, a.project_root, a.expect_fail))
  );
  
  server.tool(
    "get_dispatch_result", "Status and outcome of a dispatch: in-flight | waiting_for_developer | paused | completed | failed. Pass wait_seconds (max 55) to block until it finishes; use it when polling. waiting_for_developer and paused still run: show waiting_reason and the `next` hint, do not cancel. Coding results: success, files_touched, needs_clarification/question, pr_number, spec_wrong/spec_issue, scope_violation, frozen_test_violation. Test-writing results: frozen_files. Analysis results: `artifact` (store it with record_stage_artifact and this dispatch_id, do not copy the text) and read_only_violation. The raw `output` is left out when there is an artifact; include_raw=true returns it. Usage limits: the server moves to the next member of the model group and this call follows, so dispatch_id may differ and `rotated_from` lists the members that hit a limit; rate_limited with `rotation_skipped` means files were already changed: tell the human, do not retry on your own. `model_source` says where the model came from. Tell the human about each of these when present: `budget_warning` (at or over the spending limit: ask before dispatching more), `secrets_in_output` or `secrets_in_files` (a secret-looking string was printed or written: say so before anything is committed or pushed; it may be a fake test value), `restrictions.not_enforced` (rules the platform could not apply) and `redacted` (secret-looking strings were removed from the prompt).",
    { dispatch_id: z.string(), include_raw: z.boolean().optional(), wait_seconds: z.number().int().min(0).max(55).optional() },
    (a) => run(() => dispatchResultView(a.dispatch_id, a.include_raw, a.wait_seconds))
  );
  
  server.tool(
    "cancel_dispatch", "Stop an in-flight dispatch (kills the AI CLI and its child processes) and record it as failed with the given reason, so the stage can be retried. Use when a dispatch looks stalled and the human chose to cancel; never cancel on your own.",
    { dispatch_id: z.string(), reason: z.string().optional() },
    (a) => run(async () => fromExecutionRecord(await factoryClient.cancel(a.dispatch_id, a.reason)))
  );
  
  server.tool(
    "remove_worktree", "Delete a task's git worktree (only exists when projects.<root>.worktree is true). By default the branch and its commits stay; with delete_branch=true the task branch is deleted too (refused if it is not merged unless force=true). Use delete_branch=true when the human says to close the task with its worktree: transition the task to done first, then call this. Refuses while a session runs in it or when it has uncommitted work; pass force=true only if the human agreed to discard that work. Offer it once the task is merged or abandoned; do not call it unprompted.",
    { task_id: z.string(), project_root: z.string(), force: z.boolean().optional(), delete_branch: z.boolean().optional(), branch: z.string().optional().describe("branch to delete when the worktree is already gone; defaults to the worktree's branch") },
    (a) => run(() => removeWorktree(a.project_root, a.task_id, a.force ?? false, a.delete_branch ?? false, a.branch))
  );
  
  server.tool(
    "get_usage", "Token use (and cost where the AI CLI reports it) of finished dispatches (a verify session counts once it ends; the time it spent waiting for the developer is not in its duration), in total and by kind, platform and task. Pass task_id for one task. Tokens marked `reported` are exact; `estimated` ones are a lower bound (prompt sent plus text printed). Use when the human asks what a task or stage cost. With task_id and project_root the answer also shows the task against its budget, if one is configured.",
    { task_id: z.string().optional(), project_root: z.string().optional(), days: z.number().int().min(1).optional().describe("only dispatches finished in the last N days") },
    (a) => run(() => usageReport(a))
  );
}
