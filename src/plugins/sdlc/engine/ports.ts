import type { GateView, InputRef, OpenQuestionView } from "./next-action.js";
import type { TaskAssessment } from "../stores/assessment-store.js";
import type { Assessment, AssessedRequest } from "../../../shared/assessment.js";
import type { AssessmentState } from "../../../shared/tier.js";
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
  branch: string | null;
  branch_error: string | null;
  base_branch: string | null;
  retry_count: number;
  route: string | null;
  request: AssessedRequest | null;
  rewrite: "none" | "pending" | "approved" | "rejected";
  addendum: string | null;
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
  decisions: GateView;
  approval: { required: boolean; approved: boolean };
}

export interface PipelineInfo {
  stages: string[];
  after: string;
  max_attempts: number;
  max_test_retries: number;
  ends: "coding" | "answer";
  route_tier: "small" | "medium" | "large" | null;
}

export interface WorkflowPort {
  task(task_id: string): TaskInfo;
  pipeline(task_id: string): PipelineInfo;
  routing(project_root: string): "triage" | "assessment" | "full";
  routeTask(task_id: string, a: { status: AssessmentState; assessment: Assessment | null }): { route: string; tier: "small" | "medium" | "large"; reasons: string[] } | null;
  artifact(task_id: string, stage: string): ArtifactInfo | null;
  gates(task_id: string): GateInfo;
  acceptSuggestedAnswers(task_id: string, stage: string): string[];
  changes(task_id: string): Change[];
  testLevelsOn(project_root: string): boolean;
  testsFirst(project_root: string): boolean;
  setDispatch(task_id: string, dispatch_id: string, status: "in-flight" | "completed" | "failed", target_files?: string[]): void;
  linkPr(task_id: string, pr_number: number): void;
  overlaps(task_id: string, files: string[]): { task_id: string; same_base: boolean; files: string[] }[];
  recordArtifact(task_id: string, stage: string, content: string, input_refs: InputRef[], skill_version: string | undefined, platform: string): { version: number; path: string };
  pendingReview(task_id: string, since: string): string | null;
  reviewFeedback(task_id: string, afterCoding: string | null): string | null;
  reviewRetries(task_id: string): number;
  handleReview(task_id: string, review_dispatch_id: string): { action: string; message: string };
  lessonsDue(task_id: string): boolean;
  lessonEvidence(task_id: string): string;
  markLessonRun(task_id: string, dispatch_id: string | null): void;
  parkLessons(task_id: string, dispatch_id: string, document: string): { parked: { id: number; rule: string }[]; skipped: string[] };
  bug(task_id: string): { reproduction: "missing" | "recorded" | "waived"; repro_dispatch_id: string | null; hotfix: boolean } | null;
  recordReproduction(task_id: string, test_dispatch_id: string, run_dispatch_id: string): void;
  transitionBlock(task_id: string, target: string): string | null;
  transition(task_id: string, target: string, reason: string, needs_attention: boolean): void;
}

export interface DispatchFacts {
  success: boolean | null;
  summary: string | null;
  needs_clarification: boolean;
  question: string | null;
  spec_wrong: boolean;
  spec_issue: string | null;
  frozen_test_violation: string[];
  scope_violation: string[];
  files_touched: string[];
  pr_number: number | null;
  passed: boolean | null;
  output_tail: string | null;
  verdict: "red" | "vacuous" | "broken" | null;
  frozen_files: string[];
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
  facts: DispatchFacts;
}

export interface DispatchStart {
  task_id: string;
  project_root: string;
  stage: string;
  skill: string;
  instructions: string;
  input_refs: InputRef[];
  tier?: "small" | "medium" | "large";
}

export interface CodingStart {
  task_id: string;
  project_root: string;
  stage: string;
  branch: string;
  base_branch: string | null;
  instructions: string;
  target_files: string[];
  frozen_from: string | null;
  input_refs: InputRef[];
  tier?: "small" | "medium" | "large";
}

export interface AuthoringStart {
  task_id: string;
  project_root: string;
  stage: string;
  branch: string;
  base_branch: string | null;
  instructions: string;
  input_refs: InputRef[];
  tier?: "small" | "medium" | "large";
}

export interface ReviewStart {
  task_id: string;
  project_root: string;
  branch: string;
  base_branch: string | null;
  context: string;
  tier?: "small" | "medium" | "large";
  plan_files?: string[];
}

export interface AssessmentCheck {
  task_id: string;
  project_root: string;
  title: string;
  description: string | null;
  wait_seconds: number;
}

export interface DispatchPort {
  assess(a: AssessmentCheck): Promise<TaskAssessment>;
  startReview(a: ReviewStart): Promise<{ started: boolean; dispatch_id?: string; platform?: string; report: string }>;
  startAuthoring(a: AuthoringStart): Promise<{ dispatch_id: string; platform: string }>;
  startCoding(a: CodingStart): Promise<{ dispatch_id: string; platform: string }>;
  startTests(task_id: string, project_root: string, expect_fail: boolean): { dispatch_id: string; command: string };
  testCommand(project_root: string): string | null;
  latest(task_id: string, kind: "coding" | "test" | "test-authoring", since: string): Promise<DispatchView | null>;
  redRun(task_id: string, since: string): Promise<DispatchView | null>;
  startAnalysis(a: DispatchStart): Promise<{ dispatch_id: string; platform: string; skill_version: string }>;
  view(dispatch_id: string, waitSeconds: number): Promise<DispatchView>;
  attempts(task_id: string, stage: string, since: string): number;
  cancel(dispatch_id: string, reason: string): Promise<void>;
}
