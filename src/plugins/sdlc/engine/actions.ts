import { BUG_STAGE, LESSONS_STAGE, type Action, type InputRef } from "./next-action.js";
import { BUILDERS, authoringInstructions, bugFixScope, codingInstructions, lessonsInstructions, planScope, reviewContext, type PriorDocument } from "./instructions.js";
import type { DispatchPort, WorkflowPort } from "./ports.js";

import { tierNote, type Observation } from "./engine-types.js";
import { appendAssessmentRecord } from "../stores/assessment-store.js";
import { noteStageSession } from "./session-note.js";

function noteSession(task_id: string, dispatch_id: string, stage: string, addendum: string | null): void {
  appendAssessmentRecord({ type: "session", at: new Date().toISOString(), task_id, dispatch_id, stage, addendum: !!addendum });
}

export class Actions {
  constructor(private wf: WorkflowPort, private dx: DispatchPort) {}

  async startStage(o: Observation, action: Extract<Action, { kind: "dispatch" }>) {
    const { info } = o;
    if (!action.skill) return { outcome: "blocked" as const, detail: "the action names no skill" };
    const prior: PriorDocument[] = action.inputs.map((i) => o.docs[i.stage]).map((d) => ({ stage: d.stage, version: d.version, content: d.content }));
    const revising = action.feedback.length ? o.docs[action.stage] ?? null : null;
    const refs: InputRef[] = [...action.inputs, ...(revising ? [{ stage: revising.stage, version: revising.version }] : [])];
    const instructions = BUILDERS[action.stage]({
      task: { title: info.title, description: info.description, kind: o.state.kind, request: info.request, addendum: info.addendum, flags: info.flags },
      prior, changes: this.wf.changes(info.task_id), feedback: action.feedback,
      previous: revising ? { stage: revising.stage, version: revising.version, content: revising.content } : null,
      testLevels: action.stage === "plan" && this.wf.testLevelsOn(info.project_root),
    });
    let started: { dispatch_id: string; platform: string; skill_version: string };
    try {
      started = await this.dx.startAnalysis({ task_id: info.task_id, project_root: info.project_root, stage: action.stage, skill: action.skill, instructions, input_refs: refs, tier: o.tier?.tier });
    } catch (e: any) {
      return { outcome: "blocked" as const, detail: `the dispatch was refused: ${String(e?.message ?? e)}` };
    }
    try {
      this.wf.setDispatch(info.task_id, started.dispatch_id, "in-flight");
    } catch (e) {
      await this.dx.cancel(started.dispatch_id, "another advance already started a dispatch for this task").catch(() => undefined);
      throw e;
    }
    noteSession(info.task_id, started.dispatch_id, action.stage, info.addendum);
    noteStageSession(o, started.dispatch_id);
    return { outcome: "dispatched" as const, detail: `started ${action.skill} on ${started.platform} (${action.why})${tierNote(o)}`, dispatch_id: started.dispatch_id };
  }

  async startCoding(o: Observation, action: Extract<Action, { kind: "dispatch" }>) {
    const { info } = o;
    const doc = (s: string): PriorDocument | null => (o.docs[s] ? { stage: s, version: o.docs[s].version, content: o.docs[s].content } : null);
    const plan = doc("plan");
    const bugAnalysis = doc(BUG_STAGE);
    const target = bugAnalysis ? bugFixScope(bugAnalysis.content) : plan ? planScope(plan.content) : [];
    const instructions = codingInstructions({
      bugAnalysis,
      task: { title: info.title, description: info.description, kind: o.state.kind, request: info.request, addendum: info.addendum, flags: info.flags },
      requirement: doc("requirement"), plan, changes: this.wf.changes(info.task_id), failure: action.feedback.join("\n\n") || null, retryCount: info.retry_count,
    });
    let started: { dispatch_id: string; platform: string };
    try {
      started = await this.dx.startCoding({ task_id: info.task_id, project_root: info.project_root, stage: action.stage, branch: info.branch!, base_branch: info.base_branch, instructions, target_files: target, frozen_from: action.frozen_from ?? null, input_refs: action.inputs, tier: o.tier?.tier });
    } catch (e: any) {
      return { outcome: "blocked" as const, detail: `the coding dispatch was refused: ${String(e?.message ?? e)}` };
    }
    try {
      this.wf.setDispatch(info.task_id, started.dispatch_id, "in-flight", target.length ? target : undefined);
    } catch (e) {
      await this.dx.cancel(started.dispatch_id, "another advance already started a dispatch for this task").catch(() => undefined);
      throw e;
    }
    const overlaps = this.wf.overlaps(info.task_id, target).map((x) => `${x.task_id} also touches ${x.files.join(", ")} (${x.same_base ? "same base branch" : "a different base branch: the stories only meet if both are merged into one branch later"})`);
    noteSession(info.task_id, started.dispatch_id, action.stage, info.addendum);
    noteStageSession(o, started.dispatch_id);
    return { outcome: "dispatched" as const, detail: `started a coding session on ${started.platform}, branch ${info.branch} (${action.why})${tierNote(o)}`, dispatch_id: started.dispatch_id, warnings: overlaps };
  }

  async startLessons(o: Observation, action: Extract<Action, { kind: "dispatch" }>) {
    const { info } = o;
    const documents = ["requirement", "plan"].flatMap((s) => (o.docs[s] ? [{ stage: s, version: o.docs[s].version, content: o.docs[s].content }] : []));
    const instructions = lessonsInstructions({
      task: { title: info.title, description: info.description, kind: o.state.kind, request: info.request, addendum: null, flags: info.flags },
      evidence: this.wf.lessonEvidence(info.task_id), documents,
    });
    let started: { dispatch_id: string; platform: string };
    try {
      started = await this.dx.startAnalysis({ task_id: info.task_id, project_root: info.project_root, stage: LESSONS_STAGE, skill: action.skill!, instructions, input_refs: [], tier: "medium" });
    } catch (e: any) {
      this.wf.markLessonRun(info.task_id, null);
      return { outcome: "none" as const, detail: `no lessons were collected, the dispatch was refused: ${String(e?.message ?? e)}. Nothing else depends on them; advance again` };
    }
    try {
      this.wf.setDispatch(info.task_id, started.dispatch_id, "in-flight");
    } catch (e) {
      await this.dx.cancel(started.dispatch_id, "another advance already started a dispatch for this task").catch(() => undefined);
      throw e;
    }
    this.wf.markLessonRun(info.task_id, started.dispatch_id);
    return { outcome: "dispatched" as const, detail: `started ${action.skill} on ${started.platform} (${action.why})`, dispatch_id: started.dispatch_id };
  }

  recordReproduction(o: Observation, action: Extract<Action, { kind: "record_reproduction" }>) {
    try {
      this.wf.recordReproduction(o.info.task_id, action.test_dispatch_id, action.run_dispatch_id);
    } catch (e: any) {
      return { outcome: "blocked" as const, detail: `the server refuses the reproduction: ${String(e?.message ?? e)}` };
    }
    return { outcome: "recorded" as const, detail: `the reproduction is recorded (test ${action.test_dispatch_id}, red run ${action.run_dispatch_id}); the fix may start`, dispatch_id: action.run_dispatch_id };
  }

  async startAuthoring(o: Observation, action: Extract<Action, { kind: "dispatch" }>) {
    const { info } = o;
    const doc = (s: string): PriorDocument | null => (o.docs[s] ? { stage: s, version: o.docs[s].version, content: o.docs[s].content } : null);
    const instructions = authoringInstructions({ task: { title: info.title, description: info.description, kind: o.state.kind, request: info.request, addendum: info.addendum, flags: info.flags }, requirement: doc("requirement"), plan: doc("plan"), bugAnalysis: doc(BUG_STAGE), changes: this.wf.changes(info.task_id) });
    let started: { dispatch_id: string; platform: string };
    try {
      started = await this.dx.startAuthoring({ task_id: info.task_id, project_root: info.project_root, stage: action.stage, branch: info.branch!, base_branch: info.base_branch, instructions, input_refs: action.inputs, tier: o.tier?.tier });
    } catch (e: any) {
      return { outcome: "blocked" as const, detail: `the test-writing dispatch was refused: ${String(e?.message ?? e)}` };
    }
    try {
      this.wf.setDispatch(info.task_id, started.dispatch_id, "in-flight");
    } catch (e) {
      await this.dx.cancel(started.dispatch_id, "another advance already started a dispatch for this task").catch(() => undefined);
      throw e;
    }
    noteSession(info.task_id, started.dispatch_id, action.stage, info.addendum);
    noteStageSession(o, started.dispatch_id);
    return { outcome: "dispatched" as const, detail: `started the test-writing session on ${started.platform}, branch ${info.branch} (${action.why})${tierNote(o)}`, dispatch_id: started.dispatch_id };
  }

  async startReview(o: Observation) {
    const { info } = o;
    const doc = (s: string): PriorDocument | null => (o.docs[s] ? { stage: s, version: o.docs[s].version, content: o.docs[s].content } : null);
    try {
      const r = await this.dx.startReview({ task_id: info.task_id, project_root: info.project_root, branch: info.branch!, base_branch: info.base_branch, context: reviewContext(doc("requirement"), doc("plan"), this.wf.changes(info.task_id)), tier: o.tier?.tier, plan_files: doc("plan") ? planScope(doc("plan")!.content) : undefined });
      if (!r.started) return { outcome: "blocked" as const, detail: r.report };
      noteStageSession(o, r.dispatch_id!);
      return { outcome: "dispatched" as const, detail: `started the AI review on ${r.platform}. ${r.report}`, dispatch_id: r.dispatch_id };
    } catch (e: any) {
      return { outcome: "blocked" as const, detail: `the review was refused: ${String(e?.message ?? e)}` };
    }
  }

  reviewResult(o: Observation, dispatch_id: string) {
    try {
      const r = this.wf.handleReview(o.info.task_id, dispatch_id);
      return { outcome: "reviewed" as const, detail: `${r.action}: ${r.message}`, dispatch_id };
    } catch (e: any) {
      return { outcome: "blocked" as const, detail: `the review result could not be handled: ${String(e?.message ?? e)}`, dispatch_id };
    }
  }

  async runTests(o: Observation, expectFail: boolean) {
    const { info } = o;
    let started: { dispatch_id: string; command: string };
    try { started = this.dx.startTests(info.task_id, info.project_root, expectFail); }
    catch (e: any) { return { outcome: "blocked" as const, detail: `the test run was refused: ${String(e?.message ?? e)}` }; }
    try {
      this.wf.setDispatch(info.task_id, started.dispatch_id, "in-flight");
    } catch (e) {
      await this.dx.cancel(started.dispatch_id, "another advance already started a dispatch for this task").catch(() => undefined);
      throw e;
    }
    return { outcome: "dispatched" as const, detail: `started the tests: ${started.command}`, dispatch_id: started.dispatch_id };
  }

  moveOn(o: Observation, target: string, reason: string, needsAttention: boolean) {
    const blocked = this.wf.transitionBlock(o.info.task_id, target);
    if (blocked) return { outcome: "blocked" as const, detail: `the server refuses ${o.info.stage} -> ${target}: ${blocked}` };
    try {
      this.wf.transition(o.info.task_id, target, reason, needsAttention);
    } catch (e: any) {
      return { outcome: "blocked" as const, detail: `the server refuses ${o.info.stage} -> ${target}: ${String(e?.message ?? e)}` };
    }
    return { outcome: "transitioned" as const, detail: `${o.info.stage} -> ${target}` };
  }
}
