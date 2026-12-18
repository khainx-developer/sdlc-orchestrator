import { type Action, type Artifacts, type EnginePolicy, type TaskState } from "./next-action.js";
import type { ArtifactInfo, PipelineInfo, TaskInfo } from "./ports.js";
import { type TierChoice } from "../../../shared/tier.js";

export type Outcome = "planned" | "reviewed" | "coded" | "authored" | "tested" | "dispatched" | "waiting" | "recorded" | "dispatch_failed" | "transitioned" | "blocked" | "none";

export interface StepResult {
  task_id: string;
  stage_before: string;
  stage_after: string;
  action: Action;
  outcome: Outcome;
  detail: string;
  dispatch_id?: string;
  artifact?: { stage: string; version: number; path: string };
  warnings: string[];
  next: Action | null;
}

export interface StepOptions {
  start_review?: boolean;
  wait_seconds?: number;
  dry_run?: boolean;
}

export interface Observation {
  info: TaskInfo;
  state: TaskState;
  artifacts: Artifacts;
  policy: EnginePolicy;
  pipeline: PipelineInfo;
  docs: Record<string, ArtifactInfo>;
  tier?: TierChoice;
  task_tier?: TierChoice["tier"];
  role?: string;
}

export const MAX_WAIT_SECONDS = 55;
export const TAIL = 4000;
export const RUNNING = new Set(["in-flight", "waiting_for_developer", "paused"]);

export const tierNote = (o: Observation): string => (o.tier ? ` [model tier ${o.tier.tier}: ${o.tier.reasons.join(", ")}]` : "");
