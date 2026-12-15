import { appendAssessmentRecord, newAssessmentId } from "../plugins/sdlc/stores/assessment-store.js";

export function autoAssessAll(WorkflowClass: { prototype: { createTask: (...a: any[]) => { task_id: string } } }): void {
  const original = WorkflowClass.prototype.createTask;
  WorkflowClass.prototype.createTask = function (this: unknown, ...a: any[]) {
    const t = original.apply(this, a);
    appendAssessmentRecord({ type: "result", at: new Date().toISOString(), task_id: t.task_id, assessment_id: newAssessmentId(), dispatch_id: null, status: "assessed", assessment: { difficulty: "low", risk: "low", suggested_tier: "small" } });
    return t;
  };
}
