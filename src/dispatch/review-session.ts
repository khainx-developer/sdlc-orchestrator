import { dependencyChanges } from "./security.js";
import { coverageLines } from "../workflow/test-levels.js";
import { projectConfig, repoSettings, roleModel, featureState } from "../config/config.js";
import { recordReviewStarted } from "../stores/review-outcomes.js";
import { branchDiff, chooseReviewer, reviewInstructions, relatedFiles, extractAcceptanceCriteria } from "./review.js";
import { runPrecheck } from "./precheck.js";
import { analysisPrompt, loadSkill, bundledSkillsDir } from "./prompt.js";
import { loadConfig } from "../config/config.js";
import { existingWorktree } from "./checkout.js";
import { startAgentDispatch } from "./runner.js";
import { pickPlatform, sessionContext } from "./context.js";
import { requireGitRepo } from "./target.js";

export interface StartReviewArgs {
  task_id: string;
  project_root: string;
  branch: string;
  base_branch?: string;
  context: string;
  acceptance_criteria?: string[];
  skip_precheck?: boolean;
  additional_read_roots?: string[];
  platform?: string;
  override_budget?: boolean;
  model?: string;
}

/**
 * Start an independent review of a task branch: deterministic checks first (a change that does not lint or typecheck is not
 * worth a session), then a read-only AI session on a different platform or model where possible. Returns either the
 * failed-precheck report (no session started) or the started dispatch with what the reviewer was given.
 */
export async function startReview(a: StartReviewArgs) {
  requireGitRepo(a.project_root);
  const cfg = loadConfig();
  const skill = loadSkill("code-review", cfg.skills_dir ?? bundledSkillsDir);
  const diff = await branchDiff(a.project_root, a.branch, a.base_branch);
  const workDir = existingWorktree(a.project_root, a.task_id);
  const pre = a.skip_precheck ? null : await runPrecheck({ projectRoot: a.project_root, workDir, branch: a.branch, shapes: { mode: repoSettings(a.project_root).shape_check, base: diff.base } });
  if (pre && !pre.ok) {
    return {
      status: "precheck_failed", review_started: false, base: diff.base, checks: pre.checks,
      report: `The change on '${a.branch}' failed the automated checks, so no AI review was started (no tokens spent):

${pre.report}`,
      next: "Show the report to the human and send the task back to implementation with this output as the instructions. If the failure is a setup problem (dependencies not installed, command wrong for this repo), fix that or set lint_command / typecheck_command / dependency_audit_command / static_analysis_command (\"none\" turns one off), or call again with skip_precheck=true after the human agrees.",
    };
  }
  const criteria = a.acceptance_criteria?.length ? a.acceptance_criteria.map((c, i) => (/^AC\d+\s*[:.)]/i.test(c.trim()) ? c.trim() : `AC${i + 1}: ${c.trim()}`)) : extractAcceptanceCriteria(a.context);
  const related = await relatedFiles(a.project_root, a.branch, diff);
  const testLevels = featureState(a.project_root, "test_levels").on ? coverageLines(a.context, criteria) : [];
  const dependencies = await dependencyChanges(workDir ?? a.project_root, diff.base, a.branch);
  const reviewModel = a.model ?? roleModel(a.project_root, "review");
  const choice = chooseReviewer({ taskId: a.task_id, projectRoot: a.project_root, explicit: a.platform, model: reviewModel, fallback: pickPlatform("analysis", a.project_root, undefined, "review") });
  const roots = a.additional_read_roots ?? [];
  const ctx = sessionContext({ projectRoot: a.project_root, platformId: choice.platform, extraReadRoots: roots, withRepoInstructions: true });
  // the repo-wide model belongs to the platform that usually works on it; on another platform it may not exist, so only an explicit model is passed there
  const model = reviewModel ?? (choice.platform === choice.coded_by?.platform ? projectConfig(a.project_root)?.model : undefined);
  const m = await startAgentDispatch({
    kind: "analysis", overrideBudget: a.override_budget, task_id: a.task_id, platformId: choice.platform, skill_version: skill.version, repos: ctx.repos, repoInstructions: ctx.repoInstructionsMode,
    req: {
      projectRoot: a.project_root, extraReadRoots: ctx.readRoots, model,
      prompt: analysisPrompt({ skill: "code-review", skillBody: skill.body, instructions: reviewInstructions({ context: a.context, branch: a.branch, diff, criteria, related, precheck: pre?.report, dependencies, testLevels }), projectRoot: a.project_root, readRoots: roots, learnings: ctx.learnings, knowledge: ctx.knowledge, repoInstructions: ctx.repoInstructions }),
    },
  });
  recordReviewStarted({ task_id: a.task_id, dispatch_id: m.dispatch_id, project_root: a.project_root, platform: m.platform, model, independent: choice.independent });
  return {
    dispatch_id: m.dispatch_id, platform: m.platform, skill_version: skill.version, status: m.status,
    precheck: pre ? pre.checks.map((c) => ({ check: c.name, status: c.status, command: c.command, note: c.note })) : "skipped on request",
    acceptance_criteria_found: criteria.length, related_callers: related.callers.length, related_tests: related.tests.length,
    independent: choice.independent, independence: choice.reason, coded_by: choice.coded_by,
    base: diff.base, files_in_diff: diff.files.length, diff_truncated: diff.truncated, files_not_shown: diff.omitted,
  };
}
