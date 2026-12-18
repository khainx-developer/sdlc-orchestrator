import { appendAssessmentRecord } from "../stores/assessment-store.js";
import type { Observation } from "./engine-types.js";

export function noteStageSession(o: Observation, dispatch_id: string): void {
  if (!o.tier || !o.task_tier || !o.role) return;
  appendAssessmentRecord({ type: "stage_session", at: new Date().toISOString(), task_id: o.info.task_id, dispatch_id, role: o.role, task_tier: o.task_tier, stage_tier: o.tier.tier });
}
