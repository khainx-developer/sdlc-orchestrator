import { dependencyChanges } from "./security.js";
import { coverageLines } from "../../../shared/test-levels.js";
import { projectConfig, repoSettings, tierGroup, featureState, } from "../../../config/config.js";
import { recordReviewStarted } from "../stores/review-outcomes.js";
import { branchDiff, chooseReviewer, type ReviewChoice, reviewInstructions, relatedFiles, extractAcceptanceCriteria } from "./review.js";
import { runPrecheck } from "./precheck.js";
import { planDrift } from "./plan-drift.js";
import { analysisPrompt, loadSkill, bundledSkillsDir } from "./prompt.js";
import { loadConfig } from "../../../config/config.js";
import { existingWorktree } from "./checkout.js";
import type { StartArgs } from "./runner.js";
import { factoryClient } from "./factory-client.js";
import { pickPlatform, sessionContext, orderedMembers, taskTierChoice, type PlannedMember } from "./context.js";
import { skillTier } from "../../../shared/tier.js";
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
  tier?: "small" | "medium" | "large";
  plan_files?: string[];
}

export function reviewGroup(task_id: string, explicit: { platform?: string; model?: string; tier?: "small" | "medium" | "large" }) {
  return explicit.platform || explicit.model ? undefined : tierGroup(explicit.tier ?? skillTier("code-review", taskTierChoice(task_id) ?? { tier: "large", reasons: [], floored: true }));
}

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
  const drift = a.plan_files?.length ? planDrift(diff.files, a.plan_files, repoSettings(a.project_root).scope_allow) : undefined;
  const reviewModel = a.model;
  const fallback = pickPlatform();
  const group = reviewGroup(a.task_id, a);
  const candidates: { mem: PlannedMember; choice: ReviewChoice }[] = group
    ? orderedMembers(group).map((m) => ({ mem: { ...m, source: `model group '${group.name}'` } as PlannedMember, choice: chooseReviewer({ taskId: a.task_id, projectRoot: a.project_root, explicit: m.platform, model: m.model, fallback, via: `the review model group '${group.name}'` }) }))
    : (() => { const choice = chooseReviewer({ taskId: a.task_id, projectRoot: a.project_root, explicit: a.platform, model: reviewModel, fallback }); return [{ mem: { platform: choice.platform, model: reviewModel }, choice }]; })();
  const ordered = [...candidates.filter((c) => c.choice.independent), ...candidates.filter((c) => !c.choice.independent)];
  const plan = ordered.filter((c) => c.choice.independent === ordered[0].choice.independent);
  const roots = a.additional_read_roots ?? [];
  const build = ({ mem, choice }: { mem: PlannedMember; choice: ReviewChoice }): StartArgs => {
    const ctx = sessionContext({ projectRoot: a.project_root, session: "review", platformId: mem.platform, extraReadRoots: roots, withRepoInstructions: true });
    const model = mem.model ?? (mem.platform === choice.coded_by?.platform ? projectConfig(a.project_root)?.model : undefined);
    return {
      kind: "analysis", mcpSession: "review", overrideBudget: a.override_budget, task_id: a.task_id, platformId: mem.platform, modelSource: mem.source, skill_version: skill.version, repos: ctx.repos, repoInstructions: ctx.repoInstructionsMode,
      req: {
        projectRoot: a.project_root, extraReadRoots: ctx.readRoots, model,
        prompt: analysisPrompt({ skill: "code-review", skillBody: skill.body, instructions: reviewInstructions({ context: a.context, branch: a.branch, diff, criteria, related, precheck: pre?.report, dependencies, testLevels, drift }), projectRoot: a.project_root, readRoots: roots, decisions: ctx.decisions, learnings: ctx.learnings, knowledge: ctx.knowledge, mcp: ctx.mcp, repoInstructions: ctx.repoInstructions }),
      },
    };
  };
  const choice = plan[0].choice;
  const first = build(plan[0]);
  const model = first.req.model;
  const m = await factoryClient.submitSession({ ...first, alternates: plan.slice(1).map((c) => () => build(c)) });
  recordReviewStarted({ task_id: a.task_id, dispatch_id: m.dispatch_id, project_root: a.project_root, platform: m.platform, model, independent: choice.independent });
  return {
    dispatch_id: m.dispatch_id, platform: m.platform, skill_version: skill.version, status: m.status,
    precheck: pre ? pre.checks.map((c) => ({ check: c.name, status: c.status, command: c.command, note: c.note })) : "skipped on request",
    acceptance_criteria_found: criteria.length, related_callers: related.callers.length, related_tests: related.tests.length,
    independent: choice.independent, independence: choice.reason, coded_by: choice.coded_by,
    base: diff.base, files_in_diff: diff.files.length, diff_truncated: diff.truncated, files_not_shown: diff.omitted,
  };
}
