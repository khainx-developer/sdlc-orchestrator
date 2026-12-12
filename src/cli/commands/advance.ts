import { Workflow } from "../../plugins/sdlc/workflow/service.js";
import { createEngine } from "../../plugins/sdlc/engine/wire.js";
import type { StepResult } from "../../plugins/sdlc/engine/engine.js";
import { optionOf } from "../args.js";

const HUMAN = new Set(["await_human_approval", "await_human_answer", "needs_judgment", "done", "run_tests"]);

function line(r: StepResult): string {
  return `${r.task_id}  ${r.stage_before}${r.stage_after !== r.stage_before ? ` -> ${r.stage_after}` : ""}  ${r.action.kind}: ${r.outcome}  ${r.detail}${r.warnings.length ? `  [${r.warnings.join("; ")}]` : ""}`;
}

export async function advanceCommand(a: string[]): Promise<void> {
  const ref = a.find((x, i) => !x.startsWith("--") && !(i > 0 && a[i - 1] === "--wait"));
  if (!ref) { console.error("usage: advance <task_id|jira-key|pr#> [--follow] [--wait N] [--dry-run] [--review] [--json]"); process.exitCode = 1; return; }
  const wait = optionOf(a, "wait");
  if (wait !== undefined && (!Number.isInteger(Number(wait)) || Number(wait) < 0 || Number(wait) > 55)) { console.error("--wait must be a whole number from 0 to 55"); process.exitCode = 1; return; }
  const wf = new Workflow();
  const engine = createEngine(wf);
  const task_id = wf.findTask(ref).task_id;
  const follow = a.includes("--follow") && !a.includes("--dry-run");
  const results: StepResult[] = [];
  for (;;) {
    const r = await engine.step(task_id, { wait_seconds: wait === undefined ? (follow ? 30 : 0) : Number(wait), dry_run: a.includes("--dry-run"), start_review: a.includes("--review") });
    results.push(r);
    if (!a.includes("--json")) console.log(line(r));
    const stopped = r.outcome === "blocked" || r.outcome === "none" || r.outcome === "planned" || !r.next || HUMAN.has(r.next.kind);
    if (!follow || stopped) break;
  }
  const last = results[results.length - 1];
  if (a.includes("--json")) console.log(JSON.stringify(follow ? results : last, null, 2));
  else if (last.next) console.log(`next: ${last.next.kind}${"why" in last.next ? ` - ${last.next.why}` : ""}`);
}
