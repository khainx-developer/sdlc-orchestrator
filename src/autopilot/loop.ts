/**
 * The unattended-run loop. Each round: ask the workflow which tasks of the run can take a turn, give each one agent turn (one at a
 * time, so two stories never fight over a checkout; tasks in worktree-isolated repos may run together up to maxConcurrentTurns), then wait. All state lives in workflow.db, so a crashed or restarted runner
 * resumes where it was and an agent turn needs no memory of the previous one.
 *
 * The loop ends when the run is stopped, its deadline passes, its session budget is spent, nothing is left that a turn can advance,
 * or nothing has moved for too long (sessions that never finish).
 */
import type { Workflow } from "../workflow/service.js";
import { worktreeSettings } from "../config/config.js";
import type { TurnResult } from "./agent.js";

export interface LoopOptions {
  wf: Workflow;
  run_id: string;
  /** give one task one agent turn */
  turn: (t: { task_id: string; title: string; stage: string; project_root: string }) => Promise<TurnResult>;
  intervalMs: number;
  /** give up when nothing is runnable and nothing finished for this long (default 45 min) */
  idleLimitMs?: number;
  /** most turns running at once; only tasks in worktree-isolated repos run together (default 1) */
  maxConcurrentTurns?: number;
  /** whether a task works in its own checkout (default: its repo has worktree enabled) */
  isolated?: (t: { task_id: string; project_root: string }) => boolean;
  sleep?: (ms: number) => Promise<void>;
  log?: (line: string) => void;
}

export interface LoopResult {
  reason: "stopped" | "deadline" | "budget" | "done" | "stalled" | "agent_unavailable";
  turns: number;
}

export async function autopilotLoop(o: LoopOptions): Promise<LoopResult> {
  const { wf, run_id } = o;
  const sleep = o.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)));
  const log = o.log ?? (() => {});
  const idleLimit = o.idleLimitMs ?? 45 * 60_000;
  let turns = 0;
  let started = 0;
  const cap = Math.max(1, Math.floor(o.maxConcurrentTurns ?? 1));
  const isolated = (id: string) => {
    if (cap < 2) return false;
    const t = wf.getTask(id);
    return (o.isolated ?? ((x) => worktreeSettings(x.project_root).enabled))({ task_id: id, project_root: t.project_root });
  };
  let lastMove = Date.now();
  let startFailures = 0; // consecutive turns where the agent CLI could not even be started

  const over = (): LoopResult["reason"] | null => {
    const run = wf.autonomy.getRun(run_id);
    if (run.status !== "active") return "stopped";
    if (run.deadline && Date.parse(run.deadline) <= Date.now()) { wf.autonomy.finishRun(run_id, "deadline reached"); return "deadline"; }
    if (wf.autonomy.budget(run).exhausted) { wf.autonomy.finishRun(run_id, "session or turn limit spent"); return "budget"; }
    return null;
  };

  for (;;) {
    let end = over();
    if (end) return { reason: end, turns };
    const r = wf.autonomy.runnable(run_id);
    if (!r.open) {
      wf.autonomy.finishRun(run_id, "every task is done or parked");
      return { reason: "done", turns };
    }
    if (!r.tasks.length) {
      if (Date.now() - lastMove > idleLimit) {
        wf.autonomy.finishRun(run_id, `no task could advance for ${Math.round(idleLimit / 60_000)} minutes (sessions that never finished?)`);
        return { reason: "stalled", turns };
      }
      log(`waiting on ${r.waiting} running session(s)`);
      await sleep(o.intervalMs);
      continue;
    }
    // Split the round into waves: a run of worktree-isolated tasks (up to maxConcurrent, each in its own checkout) goes together;
    // a task that shares its repo's checkout always goes alone, so two stories never fight over one working tree.
    const waves: (typeof r.tasks)[] = [];
    for (const t of r.tasks) {
      const last = waves[waves.length - 1];
      if (isolated(t.task_id) && last && last.length < cap && isolated(last[0].task_id)) last.push(t);
      else waves.push([t]);
    }
    for (const wave of waves) {
      let stop: LoopResult["reason"] | null = null;
      const one = async (t: (typeof wave)[number]) => {
        const task = wf.getTask(t.task_id);
        wf.autonomy.logTick(run_id, t.task_id, task.stage);
        log(`turn ${++started}: ${t.task_id} "${t.title}" at ${task.stage} (${t.why})`);
        const res = await o.turn({ task_id: t.task_id, title: t.title, stage: task.stage, project_root: task.project_root });
        turns++;
        // results arrive in completion order; the counters only care about the sequence of outcomes, not which task produced them
        startFailures = res.error?.startsWith("could not start") ? startFailures + 1 : 0;
        if (startFailures >= 2 && !stop) {
          wf.autonomy.stopRun(run_id, `the orchestrator agent could not be started: ${res.error}`);
          log(`  -> stopping: ${res.error}`);
          stop = "agent_unavailable";
        }
        const after = wf.getTask(t.task_id);
        if (after.stage !== task.stage || after.parked_reason || after.dispatch_id !== task.dispatch_id) lastMove = Math.max(lastMove, Date.now());
        log(`  -> ${t.task_id}: ${res.ok ? "" : `[${res.timed_out ? "timed out" : res.error ?? `exit ${res.exit_code}`}] `}${(res.output.split(/\r?\n/).filter(Boolean).pop() ?? "(no output)").slice(0, 200)}`);
      };
      const running: Promise<void>[] = [];
      for (const t of wave) {
        end = over();
        if (end) { stop = stop ?? end; break; }
        if (wf.getTask(t.task_id).parked_reason) continue; // parked by an earlier turn of this round
        running.push(one(t));
      }
      const settled = await Promise.allSettled(running); // never leave a turn running behind our back
      const failed = settled.find((x): x is PromiseRejectedResult => x.status === "rejected");
      if (failed) throw failed.reason;
      if (stop) return { reason: stop, turns };
    }
    await sleep(o.intervalMs);
  }
}
