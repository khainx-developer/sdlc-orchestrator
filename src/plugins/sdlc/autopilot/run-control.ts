import { WorkflowError } from "../../../shared/errors.js";
import type { Workflow } from "../workflow/service.js";
import { launchRunner, readRunnerLog } from "./runner-log.js";

export function startAutonomousRun(wf: Workflow, a: Parameters<Workflow["autonomy"]["startRun"]>[0]) {
  const started = wf.autonomy.startRun(a);
  return { ...started, runner: launchRunner(started.run.run_id) };
}

export function autonomousRunStatus(wf: Workflow, a: { run_id?: string; log_lines?: number }) {
  const id = a.run_id ?? wf.autonomy.listRuns(1)[0]?.run_id;
  if (!id) throw new WorkflowError("no runs yet");
  return { ...wf.autonomy.status(id), runner_log: readRunnerLog(id, a.log_lines ?? 15) };
}

export function resumeAutonomousRun(wf: Workflow, run_id: string) {
  const r = wf.autonomy.getRun(run_id);
  if (!wf.autonomy.isLive(r)) throw new WorkflowError(`run ${r.run_id} is not active (${r.status}${r.end_reason ? `: ${r.end_reason}` : ""})`);
  return { run_id: r.run_id, runner: launchRunner(r.run_id) };
}
