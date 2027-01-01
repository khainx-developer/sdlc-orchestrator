import { WorkflowError } from "../../../shared/errors.js";
import { readDispatchMeta } from "../stores/dispatch-store.js";
import { policyVersion } from "./policy.js";
import { addOpenQuestion } from "./questions.js";
import type { Workflow } from "./service.js";
import { now } from "../../../shared/values.js";

export class SpecWrong {
  constructor(private wf: Workflow) {}

  from(task_id: string, return_to: string, a: { dispatch_id?: string; issue?: string; evidence?: string }) {
    let issue = a.issue;
    if (!issue && a.dispatch_id) {
      const m = readDispatchMeta(a.dispatch_id);
      if (m.task_id !== task_id) throw new WorkflowError(`dispatch ${a.dispatch_id} belongs to task ${m.task_id}, not ${task_id}`);
      if (!m.spec_wrong) throw new WorkflowError(`dispatch ${a.dispatch_id} did not report a wrong spec`);
      issue = m.spec_issue ?? undefined;
    }
    if (!issue) throw new WorkflowError("give dispatch_id of a spec_wrong dispatch, or issue text");
    return this.report(task_id, issue, return_to, a.evidence);
  }

  report(task_id: string, issue: string, return_to: string, evidence?: string) {
    const t = this.wf.shape(this.wf.row(task_id));
    const pol = this.wf.policy();
    if (!issue.trim()) throw new WorkflowError("issue is empty: say what is wrong and where");
    if (t.stage !== "implementation" && t.stage !== "test") throw new WorkflowError(`report_spec_wrong applies while implementing or testing; task is in '${t.stage}'`);
    if (!pol.spec_wrong_return_to.includes(return_to)) throw new WorkflowError(`policy does not allow returning to '${return_to}' (allowed: ${pol.spec_wrong_return_to.join(", ")})`);
    if (t.dispatch_status === "in-flight") throw new WorkflowError(`dispatch ${t.dispatch_id} is still in-flight`);
    const prior = (this.wf.db.prepare("SELECT COUNT(*) AS n FROM transitions WHERE task_id=? AND reason LIKE 'spec_wrong:%'").get(task_id) as any).n as number;
    if (prior >= pol.max_spec_wrong_returns)
      throw new WorkflowError(`this task was already sent back ${prior} time(s) (max_spec_wrong_returns=${pol.max_spec_wrong_returns}); stop and ask the human how to proceed (mark needs_attention, revise the spec by hand, or cancel)`);

    const detail = evidence?.trim() ? `${issue.trim()} Evidence: ${evidence.trim()}` : issue.trim();
    this.wf.recordEdgeCase(task_id, `Spec proven wrong during ${t.stage}: ${issue.trim()}`, `Sent back to '${return_to}'`, `A ${t.stage} session reported that the ${return_to} cannot be implemented as written. ${evidence?.trim() ?? ""}`.trim());

    let question: { id: string; version: number; path: string } | null = null;
    const has = this.wf.db.prepare("SELECT 1 FROM stage_artifacts WHERE task_id=? AND stage=?").get(task_id, return_to);
    if (has) {
      const a = this.wf.getArtifact(task_id, return_to);
      const r = addOpenQuestion(a.content, `[Raised during ${t.stage}] ${detail}`, `The ${t.stage} session found this ${return_to} cannot be implemented as written; it needs a decision or a revised ${return_to}.`);
      const rec = this.wf.recordArtifact(task_id, return_to, r.markdown, [{ stage: return_to, version: a.version }], undefined, "spec-wrong-handoff");
      question = { id: r.id, version: rec.version, path: rec.path };
    }

    const ts = now();
    this.wf.db.prepare("UPDATE tasks SET stage=?, stage_entered_at=?, updated_at=? WHERE task_id=?").run(return_to, ts, ts, task_id);
    this.wf.db.prepare("INSERT INTO transitions (task_id,from_stage,to_stage,reason,policy_version,created_at) VALUES (?,?,?,?,?,?)")
      .run(task_id, t.stage, return_to, `spec_wrong: ${issue.trim().slice(0, 300)}`, policyVersion(pol), ts);

    const display = [
      `Task ${task_id} sent back to ${return_to}: the ${t.stage} work found the ${return_to} cannot be implemented as written.`,
      "", `Issue: ${detail}`,
      question ? `Recorded as ${question.id} in ${return_to} v${question.version} (${question.path}).` : `There is no ${return_to} document yet, so pass the issue to the ${return_to} stage as input.`,
      "", "Options:",
      `1. answer ${question?.id ?? "the question"}   tell me the decision, I record it; or revise the ${return_to} if the answer changes the approach`,
      `2. show full text   print the ${return_to} document`,
      `3. check the code so far   the branch keeps the partial work; tell me whether to keep or discard it`,
      `4. cancel task   stop here, keeping history`,
    ].join(String.fromCharCode(10));
    return { task: this.wf.getTask(task_id), returned_to: return_to, question_id: question?.id ?? null, display };
  }
}
