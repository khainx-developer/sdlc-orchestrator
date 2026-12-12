import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { loadConfig, repoSettings, verifySettingsView, e2eSettings, featureStates, ticketSource, modelFor, roleModels, roleGroups, rolesWithoutModel } from "../../config/config.js";
import { frozenFilesFrom } from "../../plugins/sdlc/stores/dispatch-store.js";
import { budgetStatus } from "../../plugins/sdlc/stores/budget.js";
import { usageSummary } from "../../plugins/sdlc/stores/usage.js";
import { requireGitRepo } from "../../plugins/sdlc/dispatch/target.js";
import { analysisPrompt, codingPrompt, testAuthoringPrompt, e2ePrompt, loadSkill, bundledSkillsDir } from "../../plugins/sdlc/dispatch/prompt.js";
import { pickPlatform, sessionContext, memberPlan, modelSource, type PlannedMember } from "../../plugins/sdlc/dispatch/context.js";
import { startVerify, type VerifyReader } from "../../plugins/sdlc/dispatch/verify-session.js";
import { startReview } from "../../plugins/sdlc/dispatch/review-session.js";
import { prepareWorkDir, existingWorktree, removeWorktree } from "../../plugins/sdlc/dispatch/checkout.js";
import { type StartArgs, startTestDispatch, detectTestCommand } from "../../plugins/sdlc/dispatch/runner.js";
import { factoryClient } from "../../plugins/sdlc/dispatch/factory-client.js";
import { fromExecutionRecord } from "../../plugins/sdlc/stores/dispatch-record.js";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { dataDir } from "../../shared/paths.js";
import { Workflow } from "../../plugins/sdlc/workflow/service.js";
import { WorkflowError } from "../../shared/errors.js";
import { bugFixGuard } from "../../plugins/sdlc/workflow/bug.js";
import { run, overrideBudgetArg, baseArg, platformArg } from "./shared.js";

let reader: Workflow | null = null;
function workflowReader(): Workflow | null {
  if (!reader) { if (!existsSync(join(dataDir(), "workflow.db"))) return null; reader = new Workflow(undefined, { readOnly: true }); }
  return reader;
}

const noRequirements: VerifyReader = { verifyContext: () => { throw new Error("no requirement with acceptance criteria for this task"); } };

export function registerSessionTools(server: McpServer): void {
  server.tool(
    "dispatch_analysis_task",
    "Start a READ-ONLY session on the chosen AI platform running a stage skill (requirement-analysis, task-breakdown, design-analysis, plan-creation). Knowledge pages: when the user names a folder or module, dispatch a worker with skill module-analysis (or conventions, domain-rules, decision-mining), task_id and stage \"knowledge\", and the folder in instructions; never survey the repository on your own initiative. Returns a dispatch_id immediately; poll get_dispatch_result. The result's `artifact` field is the clean stage document; store it with record_stage_artifact(dispatch_id=...) rather than copying the text (skill_version and platform are recorded from the dispatch).",
    {
      task_id: z.string(), project_root: z.string(), stage: z.string().optional().describe("informational only (the workflow stage this call belongs to); the server does not need it"), skill: z.string(), instructions: z.string(),
      additional_read_roots: z.array(z.string()).optional(), platform: platformArg, override_budget: overrideBudgetArg, model: z.string().optional().describe("one-off override of projects.<root>.model and platforms.<id>.model"),
    },
    (a) => run(async () => {
      const cfg = loadConfig();
      const skill = loadSkill(a.skill, cfg.skills_dir ?? bundledSkillsDir);
      const roots = a.additional_read_roots ?? [];
      const role = a.skill === "triage-analysis" ? "triage" : "analysis";
      const plan = memberPlan(a.project_root, role, a, () => ({ platform: pickPlatform("analysis", a.project_root, a.platform ?? undefined, role), model: modelFor(a.project_root, role, a.model), source: modelSource(a.project_root, role, a.model) }));
      const build = (mem: PlannedMember): StartArgs => {
        const ctx = sessionContext({ projectRoot: a.project_root, platformId: mem.platform, extraReadRoots: roots, withRepoInstructions: true }); // a workspace's analysis runs at its root and may read every child
        return {
          kind: "analysis", overrideBudget: a.override_budget, task_id: a.task_id, platformId: mem.platform, modelSource: mem.source, skill_version: skill.version, repos: ctx.repos, repoInstructions: ctx.repoInstructionsMode,
          req: { projectRoot: a.project_root, extraReadRoots: ctx.readRoots, model: mem.model, prompt: analysisPrompt({ skill: a.skill, skillBody: skill.body, instructions: a.instructions, projectRoot: a.project_root, readRoots: roots, learnings: ctx.learnings, knowledge: ctx.knowledge, repoInstructions: ctx.repoInstructions }) },
        };
      };
      const m = await factoryClient.submitSession({ ...build(plan[0]), alternates: plan.slice(1).map((mem) => () => build(mem)) });
      return { dispatch_id: m.dispatch_id, platform: m.platform, skill_version: skill.version, status: m.status };
    })
  );
  
  server.tool(
    "dispatch_review_task",
    "Independent AI code review of a finished task branch: a READ-ONLY session, on a different platform or model than the one that wrote the code where possible, reads the diff against the base branch and judges it against the requirement and plan. Offer it as a numbered option after tests pass (it costs one session); never run it silently. Returns a dispatch_id immediately; poll get_dispatch_result. The `artifact` of the result is the review (Verdict approve | changes-requested, numbered Findings with severity and evidence, Plan compliance, Tests): show it to the human, do NOT record it as a stage document and do NOT act on it yourself. This call reports whether the reviewer is `independent` of the coder and why; if it is not, tell the human. A changes-requested verdict is advice: the human decides whether to send the task back to implementation. Before any AI session starts, the repo's lint and typecheck commands, a dependency audit (dependency_audit_command, else detected from the lock file) and a static analysis command (static_analysis_command, none unless set) run on the branch (lint_command / typecheck_command in config.json, else detected; a tool that cannot run is skipped and says so), plus a built-in scan of the C# lines the branch added for forbidden shapes such as `throw ex;`, `async void`, blocking on a Task, empty catch and string-built SQL (shape_check: off | warn | fail, default fail; a line with `// allow-forbidden: reason` is exempt); if one fails the call returns status \"precheck_failed\" with the output and NO review is started: show it to the human and send the task back to implementation. The reviewer also gets the dependencies the diff adds or changes, the acceptance criteria as a checklist and the callers and tests of the changed code.",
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
    "Start a browser verification session of an IMPLEMENTED task branch: a read-only worker opens the configured verify_url, checks each acceptance criterion of the task's requirement and writes the verification document with evidence. Offer it as a numbered option after tests pass when get_repo_settings shows verify.ready; never run it silently, and never in autopilot. Refuses without verify_url, on main or master, for a branch that does not exist, without requirement criteria, and on a platform that cannot drive a browser through MCP. The worker never changes the repo (any changed file or commit fails the dispatch). When it needs a login or another manual step the status becomes waiting_for_developer: get_dispatch_result then shows waiting_reason and a `next` hint; only the developer can finish the step, with `sdlc-orchestrator verify done <dispatch_id>` in a terminal. Returns a dispatch_id immediately; poll get_dispatch_result. When completed, store the document with record_stage_artifact(stage=\"verification\", dispatch_id=...); the developer approves it in the UI.",
    {
      task_id: z.string(), project_root: z.string(), branch: z.string().describe("use `branch` from get_task_state; it must already exist"),
      base_branch: baseArg, platform: platformArg, model: z.string().optional(), override_budget: overrideBudgetArg,
    },
    (a) => run(() => startVerify({ ...a, base_branch: a.base_branch ?? undefined, platform: a.platform ?? undefined, reader: workflowReader() ?? noRequirements }))
  );

  server.tool(
    "get_repo_settings",
    "Per-repo switches for the write sessions: e2e_ready (true when e2e_command and e2e_paths are both set, so dispatch_e2e_task can be used), tests_first (write failing tests in a separate session and freeze them), scope_check (off | warn | fail: what happens when a coding session touches files outside the plan's scope), scope_allow (extra always-allowed paths), shape_check (off | warn | fail: forbidden C# shapes in added lines, checked before the AI review) and the test command. Also `ticket_source` (jira | github): where the repo's tickets live; fetch a ticket from that tracker only. Also `models`: the model each agent role (triage, analysis, coding, test, review) would use and where that comes from (null = the platform's own default). Also `features`: which optional lifecycle options (confluence_pull, confluence_push, jira_write, ci_gate, pr_feedback, test_levels) are on for the repo, where the value came from and what is still missing; never offer a step whose option is off. Also `verify`: url, start_command, headed, handover_timeout_minutes and `ready` (true when verify_url is set, so dispatch_verify_task can be offered). Also `roles_without_model`: roles that have no model group, no model and no platform model, so their sessions run on the AI CLI's own default model (and are refused unless require_model is false): tell the human before dispatching for such a role. Also `model_groups`: roles that use a model group instead of a fixed platform and model (members tried in order; the next one is used when one hits a usage limit). Also `features`: which optional lifecycle options (confluence_pull, confluence_push, jira_write, ci_gate, pr_feedback, test_levels) are on for the repo, where the value came from and what is still missing; never offer a step whose option is off. Read once before the implementation stage.",
    { project_root: z.string() },
    (a) => run(() => ({ ...repoSettings(a.project_root), verify: verifySettingsView(a.project_root), models: roleModels(a.project_root), model_groups: roleGroups(a.project_root), roles_without_model: rolesWithoutModel(a.project_root), features: featureStates(a.project_root), ticket_source: ticketSource(a.project_root), e2e_ready: !!e2eSettings(a.project_root).command && e2eSettings(a.project_root).paths.length > 0 }))
  );
  
  server.tool(
    "dispatch_test_authoring_task",
    "Start a read+write session that writes ONLY the failing tests for a task, from the plan's Test Plan, before any production code exists (the optional tests-first step of implementation). Same branch rules as dispatch_coding_task. When it completes, `frozen_files` lists the test files to freeze; then run_tests with expect_fail=true and check `verdict` is red, and pass this dispatch_id as frozen_from_dispatch to dispatch_coding_task. Returns a dispatch_id immediately; poll get_dispatch_result.",
    {
      task_id: z.string(), project_root: z.string(), branch: z.string().describe("use `branch` from get_task_state"),
      instructions: z.string().describe("the plan's Test Plan and the requirement's acceptance criteria; the repo's test conventions are found by the session itself"),
      base_branch: baseArg,
      test_paths: z.array(z.string()).optional().describe("where tests belong (files, dirs or globs). Files written elsewhere are reported as scope_violation; those inside become the frozen set"),
      additional_read_roots: z.array(z.string()).optional(), platform: platformArg, override_budget: overrideBudgetArg, model: z.string().optional().describe("a smaller model is usually enough for this step"),
    },
    (a) => run(async () => {
      if (/^(main|master)$/.test(a.branch)) throw new Error("refusing to dispatch work onto main/master");
      requireGitRepo(a.project_root);
      const workDir = await prepareWorkDir(a.project_root, a.branch, a.task_id, a.base_branch, a.test_paths);
      const roots = a.additional_read_roots ?? [];
      const plan = memberPlan(a.project_root, "test", a, () => ({ platform: pickPlatform("coding", a.project_root, a.platform ?? undefined, "test"), model: modelFor(a.project_root, "test", a.model), source: modelSource(a.project_root, "test", a.model) }));
      const build = (mem: PlannedMember): StartArgs => {
        const ctx = sessionContext({ projectRoot: a.project_root, extraReadRoots: roots });
        return {
          workDir: workDir === a.project_root ? undefined : workDir, kind: "test-authoring", overrideBudget: a.override_budget, task_id: a.task_id, platformId: mem.platform, modelSource: mem.source, branch: a.branch, testPaths: a.test_paths,
          req: { projectRoot: a.project_root, extraReadRoots: ctx.readRoots, model: mem.model, prompt: testAuthoringPrompt({ instructions: a.instructions, projectRoot: workDir, branch: a.branch, readRoots: roots, testPaths: a.test_paths, learnings: ctx.learnings, knowledge: ctx.knowledge }) },
        };
      };
      const m = await factoryClient.submitSession({ ...build(plan[0]), alternates: plan.slice(1).map((mem) => () => build(mem)) });
      return { dispatch_id: m.dispatch_id, platform: m.platform, branch: a.branch, status: m.status, worktree: m.worktree };
    })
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
    (a) => run(async () => {
      if (/^(main|master)$/.test(a.branch)) throw new Error("refusing to dispatch work onto main/master");
      requireGitRepo(a.project_root);
      const e2e = e2eSettings(a.project_root);
      if (!e2e.command || !e2e.paths.length) throw new Error(`e2e is not set up for ${a.project_root}: set both e2e_command and e2e_paths (sdlc-orchestrator config set e2e_command "<cmd>" --repo <path>; config set e2e_paths "e2e" --repo <path>).`);
      const workDir = await prepareWorkDir(a.project_root, a.branch, a.task_id, a.base_branch, e2e.paths);
      const roots = a.additional_read_roots ?? [];
      const plan = memberPlan(a.project_root, "test", a, () => ({ platform: pickPlatform("coding", a.project_root, a.platform ?? undefined, "test"), model: modelFor(a.project_root, "test", a.model), source: modelSource(a.project_root, "test", a.model) }));
      const build = (mem: PlannedMember): StartArgs => {
        const ctx = sessionContext({ projectRoot: a.project_root, extraReadRoots: roots });
        return {
          workDir: workDir === a.project_root ? undefined : workDir, kind: "e2e", overrideBudget: a.override_budget, task_id: a.task_id, platformId: mem.platform, modelSource: mem.source, branch: a.branch, e2ePaths: e2e.paths, e2eCommand: e2e.command!,
          req: { projectRoot: a.project_root, extraReadRoots: ctx.readRoots, model: mem.model, prompt: e2ePrompt({ instructions: a.instructions, projectRoot: workDir, branch: a.branch, readRoots: roots, e2ePaths: e2e.paths, e2eCommand: e2e.command!, learnings: ctx.learnings, knowledge: ctx.knowledge }) },
        };
      };
      const m = await factoryClient.submitSession({ ...build(plan[0]), alternates: plan.slice(1).map((mem) => () => build(mem)) });
      return { dispatch_id: m.dispatch_id, platform: m.platform, branch: a.branch, status: m.status, worktree: m.worktree, e2e_paths: e2e.paths };
    })
  );

  server.tool(
    "dispatch_coding_task",
    "Start a read+write coding session on the chosen AI platform, on the task's branch (created if missing; never main). The session follows the repo's own agent/skill conventions. `target_files` is the plan's allowed scope: files this session touches outside it come back as scope_violation (a warning unless the repo's scope_check is fail). Pass frozen_from_dispatch after a test-authoring step: those tests are frozen and editing one fails the dispatch (frozen_test_violation). For a task of kind bug the server refuses until the reproduction is recorded (record_bug_reproduction, or record_cannot_reproduce by the human's word), freezes the recorded test itself, requires target_files and forces scope_check to fail. If the session finds the plan itself is wrong it returns spec_wrong + spec_issue: hand that to report_spec_wrong (workflow-state), do not retry. Returns a dispatch_id immediately; poll get_dispatch_result.",
    {
      task_id: z.string(), project_root: z.string(), stage: z.string().optional().describe("informational only (the workflow stage this call belongs to); the server does not need it"), branch: z.string().describe("use `branch` from get_task_state (named by branch_pattern in config.json, default story/{key}); if get_task_state shows branch_error, report it instead of dispatching"),
      instructions: z.string(), target_files: z.array(z.string()).optional().describe("the plan's 'Files touched': files, directories or globs this session may change"),
      additional_read_roots: z.array(z.string()).optional(),
      base_branch: baseArg,
      frozen_from_dispatch: z.string().optional().describe("dispatch_id of a completed dispatch_test_authoring_task of this task; its test files are frozen"),
      platform: platformArg, override_budget: overrideBudgetArg, model: z.string().optional(),
    },
    (a) => run(async () => {
      if (/^(main|master)$/.test(a.branch)) throw new Error("refusing to dispatch coding work onto main/master");
      requireGitRepo(a.project_root);
      const wfr = workflowReader();
      if (!wfr) throw new WorkflowError(`unknown task_id '${a.task_id}': no task exists yet. Start with create_task (or find_task), then work the stages in order.`);
      wfr.requireImplementationStage(a.task_id);
      const bug = bugFixGuard(wfr, a.task_id, a);
      let retrying = false;
      try { retrying = (wfr?.getTask(a.task_id).retry_count ?? 0) > 0; } catch { /* unknown task: not a retry */ }
      const frozenId = bug ? bug.frozen_from_dispatch : a.frozen_from_dispatch;
      const instructions = bug ? `${bug.instructions_prefix}

${a.instructions}` : a.instructions;
      const frozenFiles = frozenId ? frozenFilesFrom(a.task_id, frozenId) : undefined;
      const workDir = await prepareWorkDir(a.project_root, a.branch, a.task_id, a.base_branch, a.target_files);
      const roots = a.additional_read_roots ?? [];
      const plan = memberPlan(a.project_root, "coding", a, () => ({ platform: pickPlatform("coding", a.project_root, a.platform ?? undefined), model: modelFor(a.project_root, "coding", a.model, { retry: retrying }), source: modelSource(a.project_root, "coding", a.model, retrying) }));
      const build = (mem: PlannedMember): StartArgs => {
        const ctx = sessionContext({ projectRoot: a.project_root, extraReadRoots: roots, taskFiles: a.target_files });
        return {
          workDir: workDir === a.project_root ? undefined : workDir, kind: "coding", overrideBudget: a.override_budget, task_id: a.task_id, platformId: mem.platform, modelSource: mem.source, branch: a.branch, targetFiles: a.target_files, frozenFiles, scopeCheck: bug?.scope_check,
          req: { projectRoot: a.project_root, extraReadRoots: ctx.readRoots, model: mem.model, prompt: codingPrompt({ instructions, projectRoot: workDir, branch: a.branch, readRoots: roots, targetFiles: a.target_files, frozenFiles, learnings: ctx.learnings, knowledge: ctx.knowledge }) },
        };
      };
      const m = await factoryClient.submitSession({ ...build(plan[0]), alternates: plan.slice(1).map((mem) => () => build(mem)) });
      return { dispatch_id: m.dispatch_id, platform: m.platform, branch: a.branch, status: m.status, worktree: m.worktree, frozen_files: frozenFiles ?? [] };
    })
  );
  
  server.tool(
    "run_tests", "Run the repo's test command (config.json projects.<root>.test_command, else auto-detected). Returns a dispatch_id; result has passed + output tail + duration_ms. With expect_fail=true (after a test-authoring step) the result also has `verdict`: red = the tests ran and failed (what you want before the code exists), vacuous = they passed so they check nothing new, broken = the suite could not run (import/compile error, nothing collected). Heuristic on the output: show it to the human, do not decide alone.",
    { task_id: z.string(), project_root: z.string(), expect_fail: z.boolean().optional() },
    (a) => run(() => {
      requireGitRepo(a.project_root);
      const cmd = detectTestCommand(a.project_root);
      if (!cmd) throw new Error(`no test command detected for ${a.project_root}; set projects."<root>".test_command in config.json`);
      const m = startTestDispatch(a.task_id, a.project_root, cmd, a.expect_fail ?? false, existingWorktree(a.project_root, a.task_id));
      return { dispatch_id: m.dispatch_id, command: cmd, status: m.status };
    })
  );
  
  server.tool(
    "get_dispatch_result", "Status and outcome of a dispatch. Pass wait_seconds (max 55) to block until it finishes instead of returning immediately; use it when polling. status in-flight | waiting_for_developer | paused | completed | failed. A verify session in waiting_for_developer or paused is still running: the result has waiting_reason, waiting_since and a `next` hint telling the human which `sdlc-orchestrator verify` command to run; do not cancel it or tell the human to do the step for you. `model` is the model the session ran with and `model_source` says where it came from (named on the call, model group, role, repo model, platforms.<id>.model, or CLI default = none was set and the AI CLI chose). When a role uses a model group and a member hits a usage limit, the server starts the next member as a new dispatch and this call follows to it: the result is the newest one (its dispatch_id may differ from the one you passed) and `rotated_from` lists the members that hit a limit. A session that hit a limit after changing files is not rotated: it fails with rate_limited and `rotation_skipped`; tell the human, do not retry on your own. rate_limited with no rotated_from and no rotation_skipped means no member was left. Coding results include files_changed (everything dirty) and files_touched (what this session changed), success, needs_clarification/question, pr_number, spec_wrong/spec_issue, scope_violation and frozen_test_violation; test-authoring results include frozen_files; analysis results include `artifact` (the clean stage document) and read_only_violation if the session touched files. To keep your context small the raw `output` is left out when an artifact was extracted; pass include_raw=true to get it. To store the artifact, call record_stage_artifact with this dispatch_id; do not copy the text. If `budget_warning` is present the task is at or over its spending limit: tell the human and ask before dispatching more. If `secrets_in_output` or `secrets_in_files` is present, a secret-looking string (kind, count, never the value) appeared in what the session printed or in a file it wrote: tell the human before anything is committed, pushed or recorded, and name the files; it may be a fake test value, so say it is a warning, not proof. If `restrictions` is present, `applied` lists the secret-file, command and sandbox rules the platform enforced for the session and `not_enforced` what it could not (tell the human about anything under `not_enforced`). If `redacted` is present, secret-looking strings (kind -> count) were removed from the prompt before it was sent: tell the human, and suggest keeping secrets out of tickets and repo files.",
    { dispatch_id: z.string(), include_raw: z.boolean().optional(), wait_seconds: z.number().int().min(0).max(55).optional() },
    (a) => run(async () => {
      const { output, ...rest } = fromExecutionRecord(await factoryClient.get(a.dispatch_id, a.wait_seconds));
      const next = rest.status === "waiting_for_developer" ? `tell the developer to run: sdlc-orchestrator verify done ${a.dispatch_id}` : rest.status === "paused" ? `the developer paused it; they resume it with: sdlc-orchestrator verify resume ${a.dispatch_id}` : undefined;
      const view = next ? { ...rest, next } : rest;
      return a.include_raw || !rest.artifact ? { ...view, output } : view;
    })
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
    (a) => run(() => ({ ...usageSummary({ taskId: a.task_id, days: a.days }), budget: a.task_id && a.project_root ? budgetStatus(a.task_id, a.project_root) : undefined }))
  );
}
