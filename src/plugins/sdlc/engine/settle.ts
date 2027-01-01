import { BUG_STAGE, LESSONS_STAGE } from "./next-action.js";
import type { ArtifactInfo, DispatchPort, DispatchView, TaskInfo, WorkflowPort } from "./ports.js";

import { MAX_WAIT_SECONDS, RUNNING, type Observation } from "./engine-types.js";

export class Settler {
  constructor(private wf: WorkflowPort, private dx: DispatchPort) {}

  async settle(o: Observation, dispatch_id: string | null, wait: number) {
    const { info } = o;
    if (!dispatch_id) return { outcome: "blocked" as const, detail: "the task is marked in-flight without a dispatch id; fix it with set_dispatch_status" };
    let v: DispatchView;
    try { v = await this.dx.view(dispatch_id, Math.min(MAX_WAIT_SECONDS, Math.max(0, Math.floor(wait)))); }
    catch (e: any) { return { outcome: "blocked" as const, detail: `cannot read dispatch ${dispatch_id}: ${String(e?.message ?? e)}; if it is gone, fix the status with set_dispatch_status` }; }
    if (RUNNING.has(v.status)) return { outcome: "waiting" as const, detail: `dispatch ${v.dispatch_id} is ${v.status}`, dispatch_id: v.dispatch_id };
    if (o.state.review.pending?.dispatch_id === dispatch_id) return { outcome: "reviewed" as const, detail: `the review ${v.dispatch_id} finished; advance again to handle its verdict`, dispatch_id: v.dispatch_id };
    if (v.kind === "coding" || v.kind === "test" || v.kind === "test-authoring") return this.settleWork(info, v);
    const foreign = this.foreign(info, v);
    if (foreign) return { outcome: "blocked" as const, detail: foreign, dispatch_id: v.dispatch_id };
    const warnings = v.secrets_in_output ? [`secret-looking strings appeared in the session's output (${Object.entries(v.secrets_in_output).map(([k, n]) => `${k}: ${n}`).join(", ")}); tell the human`] : [];
    if (v.status === "failed" || v.read_only_violation.length) {
      this.wf.setDispatch(info.task_id, v.dispatch_id, "failed");
      const why = v.read_only_violation.length ? `it changed files although read-only (${v.read_only_violation.slice(0, 5).join(", ")}): untrusted, nothing recorded` : v.error ?? "it failed";
      return { outcome: "dispatch_failed" as const, detail: `dispatch ${v.dispatch_id} failed: ${why}`, dispatch_id: v.dispatch_id, warnings };
    }
    if (!v.artifact?.trim()) {
      this.wf.setDispatch(info.task_id, v.dispatch_id, "failed");
      return { outcome: "dispatch_failed" as const, detail: `dispatch ${v.dispatch_id} completed without a document`, dispatch_id: v.dispatch_id, warnings };
    }
    if (v.stage === LESSONS_STAGE) return this.settleLessons(info, v, warnings);
    const rec = this.wf.recordArtifact(info.task_id, v.stage!, v.artifact, v.input_refs, v.skill_version ?? undefined, v.platform);
    this.wf.setDispatch(info.task_id, v.dispatch_id, "completed");
    return { outcome: "recorded" as const, detail: `recorded the ${v.stage} document v${rec.version} from ${v.dispatch_id}`, dispatch_id: v.dispatch_id, artifact: { stage: v.stage!, version: rec.version, path: rec.path }, warnings };
  }

  settleLessons(info: TaskInfo, v: DispatchView, warnings: string[]) {
    const r = this.wf.parkLessons(info.task_id, v.dispatch_id, v.artifact!);
    this.wf.setDispatch(info.task_id, v.dispatch_id, "completed");
    const found = r.parked.length
      ? `${r.parked.length} decision(s) proposed for the user to approve, none in force yet: ${r.parked.map((p) => `candidate ${p.id}: ${p.rule}`).join("; ")}`
      : "no new decision to propose";
    return { outcome: "recorded" as const, detail: `lessons from this task: ${found}${r.skipped.length ? ` (skipped: ${r.skipped.join("; ")})` : ""}`, dispatch_id: v.dispatch_id, warnings };
  }

  settleWork(info: TaskInfo, v: DispatchView) {
    if (v.task_id !== info.task_id) return { outcome: "blocked" as const, detail: `dispatch ${v.dispatch_id} belongs to another task; fix the status with set_dispatch_status`, dispatch_id: v.dispatch_id };
    const warnings = [
      ...(v.secrets_in_output ? [`secret-looking strings appeared in the session's output (${Object.entries(v.secrets_in_output).map(([k, n]) => `${k}: ${n}`).join(", ")}); tell the human`] : []),
      ...(v.facts.scope_violation.length ? [`files outside the plan's scope were changed: ${v.facts.scope_violation.slice(0, 8).join(", ")}; show them to the human`] : []),
    ];
    if (v.kind === "test-authoring") {
      this.wf.setDispatch(info.task_id, v.dispatch_id, v.status === "completed" ? "completed" : "failed");
      if (v.status === "failed") return { outcome: "dispatch_failed" as const, detail: `the test-writing dispatch ${v.dispatch_id} failed: ${v.error ?? "it failed"}`, dispatch_id: v.dispatch_id, warnings };
      return { outcome: "authored" as const, detail: `the test-writing session wrote ${v.facts.frozen_files.length} test file(s): ${v.facts.frozen_files.slice(0, 8).join(", ")}`, dispatch_id: v.dispatch_id, warnings };
    }
    if (v.kind === "test" && v.facts.verdict) {
      this.wf.setDispatch(info.task_id, v.dispatch_id, "completed");
      return { outcome: "tested" as const, detail: `the new tests were run before the code: ${v.facts.verdict}${v.facts.verdict === "red" ? "" : ` (${(v.facts.output_tail ?? "").slice(-300)})`}`, dispatch_id: v.dispatch_id, warnings };
    }
    if (v.kind === "test") {
      this.wf.setDispatch(info.task_id, v.dispatch_id, v.facts.passed ? "completed" : "failed");
      const tail = (v.facts.output_tail ?? "").slice(-300);
      return { outcome: "tested" as const, detail: v.facts.passed ? "the tests passed" : `the tests failed${v.error ? ` (${v.error})` : ""}: ${tail}`, dispatch_id: v.dispatch_id, warnings };
    }
    this.wf.setDispatch(info.task_id, v.dispatch_id, v.status === "completed" ? "completed" : "failed");
    if (v.facts.pr_number) this.wf.linkPr(info.task_id, v.facts.pr_number);
    if (v.status === "failed") return { outcome: "dispatch_failed" as const, detail: `coding dispatch ${v.dispatch_id} failed: ${v.error ?? "it failed"}`, dispatch_id: v.dispatch_id, warnings };
    return { outcome: "coded" as const, detail: `coding dispatch ${v.dispatch_id} finished: ${v.facts.summary ?? "(no summary)"}${v.facts.files_touched.length ? `; changed ${v.facts.files_touched.slice(0, 8).join(", ")}` : ""}`, dispatch_id: v.dispatch_id, warnings };
  }

  foreign(info: TaskInfo, v: DispatchView): string | null {
    if (v.task_id !== info.task_id || v.kind !== "analysis") return `dispatch ${v.dispatch_id} is not an analysis dispatch of this task; check it, then fix the status with set_dispatch_status`;
    if (v.stage !== info.stage && !(v.stage === BUG_STAGE && info.stage === "implementation") && !(v.stage === LESSONS_STAGE && info.stage === "review")) return `dispatch ${v.dispatch_id} was not started by advance for stage '${info.stage}'; record it with record_stage_artifact or mark it with set_dispatch_status, then advance again`;
    return null;
  }

  async lastDispatch(info: TaskInfo, docs: Record<string, ArtifactInfo>): Promise<DispatchView | null> {
    if (!info.dispatch_id) return null;
    let v: DispatchView;
    try { v = await this.dx.view(info.dispatch_id, 0); } catch { return null; }
    const ours = v.stage === info.stage || (v.stage === BUG_STAGE && info.stage === "implementation");
    if (!ours || v.started_at < info.stage_entered_at) return null;
    const doc = docs[v.stage ?? info.stage];
    if (doc && doc.created_at > v.started_at) return null;
    return v;
  }
}
