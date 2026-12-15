import type { Assessment } from "../../../shared/assessment.js";
import { assessedTier, maxTier, tierFloors, type AssessmentState, type Tier } from "../../../shared/tier.js";
import type { Route, RouteName } from "./policy.js";
import { routeFor, type RouteFlags, type TriageRules } from "./triage.js";

export interface RouterInput {
  kind: string;
  status: AssessmentState;
  assessment?: Assessment | null;
  flags: RouteFlags & { files_affected: number; has_precedent: boolean };
  retried_after_test_failure: boolean;
  rewrite?: "none" | "pending" | "approved" | "rejected";
  routes: Record<RouteName, Route>;
  triage: TriageRules;
}

export interface RouteChoice {
  route: RouteName;
  tier: Tier;
  reasons: string[];
}

export function chooseRoute(i: RouterInput): RouteChoice {
  const floors = tierFloors({ status: i.status, assessment: i.assessment, breaking: i.flags.breaking, reversible: i.flags.reversible, retried_after_test_failure: i.retried_after_test_failure, rewrite: i.rewrite });
  if (floors.length) return { route: "full", tier: "large", reasons: floors };
  if (i.kind === "investigation") return { route: "answer", tier: i.routes.answer.tier, reasons: ["an investigation: one read-only question, no code"] };
  const triage = routeFor(i.flags, i.triage);
  if (triage.heavy) return { route: "full", tier: i.routes.full.tier, reasons: triage.reasons };
  const a = i.assessment!;
  const seen = `assessed ${a.difficulty} difficulty and ${a.risk} risk`;
  if (a.difficulty === "high" || a.risk === "high") return { route: "full", tier: i.routes.full.tier, reasons: [seen] };
  const wanted = assessedTier(a);
  if (a.difficulty === "medium" || a.risk === "medium") return { route: "light", tier: maxTier(i.routes.light.tier, wanted), reasons: [seen] };
  return { route: "direct", tier: maxTier(i.routes.direct.tier, wanted), reasons: [seen] };
}
