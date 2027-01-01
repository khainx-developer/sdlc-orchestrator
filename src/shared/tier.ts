import type { Assessment } from "./assessment.js";

export type Tier = "small" | "medium" | "large";

const ORDER: Tier[] = ["small", "medium", "large"];

export function maxTier(...tiers: (Tier | undefined)[]): Tier {
  return tiers.reduce<Tier>((m, t) => (t && ORDER.indexOf(t) > ORDER.indexOf(m) ? t : m), "small");
}
export type AssessmentState = "none" | "pending" | "assessed" | "unparsed" | "failed";

export interface TierInput {
  status: AssessmentState;
  assessment?: Assessment | null;
  breaking: boolean;
  reversible: boolean;
  retried_after_test_failure: boolean;
  review_changes_requested?: boolean;
  route_tier?: Tier;
  rewrite?: "none" | "pending" | "approved" | "rejected";
}

export interface TierChoice {
  tier: Tier;
  reasons: string[];
  floored?: true;
}

export const STAGE_OFFSETS: Record<string, number> = {
  requirement: -1,
  design: 1,
  plan: 1,
  "bug-analysis": 1,
  "test-authoring": 0,
  coding: 0,
  review: 1,
};

export const SKILL_ROLES: Record<string, string> = {
  "requirement-analysis": "requirement",
  "design-analysis": "design",
  "plan-creation": "plan",
  "task-breakdown": "plan",
  "bug-reproduction": "bug-analysis",
  "code-review": "review",
};

export const SKILL_DEFAULT_TIERS: Record<string, Tier> = {
  "assessment-analysis": "small",
  "triage-analysis": "small",
  "module-analysis": "medium",
  conventions: "medium",
  "domain-rules": "medium",
  "decision-mining": "medium",
  "lesson-mining": "medium",
  "claim-verification": "medium",
  "edge-case-review": "medium",
};

export function skillTier(skill: string, task: TierChoice | null): Tier {
  if (skill === "assessment-analysis") return "small";
  if (task) return stageTier(task, SKILL_ROLES[skill] ?? "").tier;
  return SKILL_DEFAULT_TIERS[skill] ?? "large";
}

export function stageTier(choice: TierChoice, role: string): TierChoice {
  const offset = choice.floored ? 0 : STAGE_OFFSETS[role] ?? 0;
  const at = Math.min(ORDER.length - 1, Math.max(0, ORDER.indexOf(choice.tier) + offset));
  const tier = ORDER[at];
  if (tier === choice.tier) return choice;
  return { tier, reasons: [...choice.reasons, `the ${role} stage runs one tier ${offset > 0 ? "above" : "below"} the task tier ${choice.tier}`] };
}

const MISSING: Record<Exclude<AssessmentState, "assessed">, string> = {
  none: "assessment missing",
  pending: "assessment not finished",
  unparsed: "assessment unparsed",
  failed: "assessment failed",
};

export function tierFloors(i: TierInput): string[] {
  const floors: string[] = [];
  if (i.breaking) floors.push("breaking");
  if (!i.reversible) floors.push("not reversible");
  if (i.status !== "assessed") floors.push(MISSING[i.status as Exclude<AssessmentState, "assessed">]);
  else if (!i.assessment) floors.push(MISSING.none);
  if (i.retried_after_test_failure) floors.push("a test failed on an earlier try");
  if (i.review_changes_requested) floors.push("a review asked for changes on an earlier try");
  if (i.rewrite === "pending") floors.push("the rewritten request is not approved yet");
  if (i.rewrite === "rejected") floors.push("the rewritten request was rejected");
  return floors;
}

export function assessedTier(a: Assessment): Tier {
  const level = (l: Assessment["difficulty"]): Tier => (l === "high" ? "large" : l === "medium" ? "medium" : "small");
  return maxTier(level(a.difficulty), level(a.risk), a.suggested_tier);
}

export function chooseTier(i: TierInput): TierChoice {
  const floors = tierFloors(i);
  if (floors.length) return { tier: "large", reasons: floors, floored: true };
  const a = i.assessment!;
  const tier = maxTier(assessedTier(a), i.route_tier);
  const seen = `assessed ${a.difficulty} difficulty and ${a.risk} risk, suggested ${a.suggested_tier}`;
  return { tier, reasons: [i.route_tier && tier === i.route_tier && tier !== assessedTier(a) ? `${seen}; the task's route needs at least ${i.route_tier}` : seen] };
}
