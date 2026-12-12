import type { GateView, InputRef, OpenQuestionView } from "./next-action.js";
import type { Change } from "./instructions.js";

export interface TaskInfo {
  task_id: string;
  project_root: string;
  title: string;
  description: string | null;
  kind: string;
  stage: string;
  stage_entered_at: string;
  terminal: boolean;
  autonomous: boolean;
  parked_reason: string | null;
  dispatch_id: string | null;
  dispatch_status: "in-flight" | "completed" | "failed" | null;
  flags: { files_affected: number; reversible: boolean; breaking: boolean; has_precedent: boolean; requirement_clarity: string };
}

export interface ArtifactInfo {
  stage: string;
  version: number;
  created_at: string;
  content: string;
  path: string;
  open_questions: OpenQuestionView[];
}

export interface GateInfo {
  requirement: GateView;
  test_levels: GateView;
  approval: { required: boolean; approved: boolean };
}

export interface PipelineInfo {
  stages: string[];
  after: string;
  max_attempts: number;
}

export interface WorkflowPort {
  task(task_id: string): TaskInfo;
  pipeline(): PipelineInfo;
  artifact(task_id: string, stage: string): ArtifactInfo | null;
  gates(task_id: string): GateInfo;
  changes(task_id: string): Change[];
  testLevelsOn(project_root: string): boolean;
  setDispatch(task_id: string, dispatch_id: string, status: "in-flight" | "completed" | "failed"): void;
  recordArtifact(task_id: string, stage: string, content: string, input_refs: InputRef[], skill_version: string | undefined, platform: string): { version: number; path: string };
  transitionBlock(task_id: string, target: string): string | null;
  transition(task_id: string, target: string, reason: string): void;
}

export interface DispatchView {
  dispatch_id: string;
  task_id: string;
  kind: string;
  status: "in-flight" | "waiting_for_developer" | "paused" | "completed" | "failed";
  stage: string | null;
  started_at: string;
  error: string | null;
  read_only_violation: string[];
  secrets_in_output: Record<string, number> | null;
  input_refs: InputRef[];
  skill_version: string | null;
  platform: string;
  artifact: string | null;
}

export interface DispatchStart {
  task_id: string;
  project_root: string;
  stage: string;
  skill: string;
  instructions: string;
  input_refs: InputRef[];
}

export interface DispatchPort {
  startAnalysis(a: DispatchStart): Promise<{ dispatch_id: string; platform: string; skill_version: string }>;
  view(dispatch_id: string, waitSeconds: number): Promise<DispatchView>;
  attempts(task_id: string, stage: string, since: string): number;
  cancel(dispatch_id: string, reason: string): Promise<void>;
}
