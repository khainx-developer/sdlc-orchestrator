/**
 * Bug-fix workflow (docs/lifecycle-workflow.md, "The bug-fix workflow in detail"). A task has a kind, `feature` or `bug`. A bug is
 * proved before it is fixed: a failing test is written and frozen, and no fix is dispatched until that proof is recorded (or the
 * human records that the bug cannot be reproduced). The rules are checked here and in the dispatch tool, not left to the prompt.
 *
 *   reproduction   missing | recorded | waived
 *   recorded       a completed test-authoring dispatch of this task that wrote test files, plus a run_tests(expect_fail) dispatch of
 *                  this task, run after it, whose verdict is red. The test files are then frozen for every fix dispatch.
 *   waived         the human says it cannot be reproduced, with a reason. Never in an autonomous run, never for a hotfix.
 *   hotfix         a production bug: starts at the light stage and needs ci_gate on, but still needs the reproduction, a clean AI review
 *                  and a passing CI gate before done. The production gate itself belongs to the deploy option (not built yet).
 */
import { redactSecrets } from "../config/redact.js";
import { readDispatchMeta, frozenFilesFrom } from "../stores/dispatch-store.js";
import { WorkflowError } from "./errors.js";
import type { Workflow } from "./service.js";

export type TaskKind = "feature" | "bug";
export type ReproState = "missing" | "recorded" | "waived";

const now = () => new Date().toISOString();
const squash = (s: string) => s.replace(/\s+/g, " ").trim();

/** What a fix session is told, ahead of the task's own instructions. */
export const BUG_FIX_INSTRUCTIONS = [
  "This is a BUG FIX. Fix the cause of the bug and nothing else: no refactoring, no new features, no cleanup of nearby code.",
  "A failing test that shows the bug has been written and is frozen. Do not edit, delete, skip or weaken it; make it pass by fixing the production code.",
  "Stay inside the files you were given. If the real cause is elsewhere, stop and say so in your result instead of widening the change.",
].join("\n");

export interface BugView {
  hotfix: boolean;
  reproduction: ReproState;
  repro_dispatch_id: string | null;
  cannot_reproduce_reason: string | null;
  root_cause: string | null;
}

export class Bugs {
  constructor(private wf: Workflow) {}
  private get db() { return this.wf.db; }

  private bug(task_id: string) {
    const t = this.wf.getTask(task_id);
    if (t.kind !== "bug") throw new WorkflowError(`task ${task_id} is a ${t.kind} task; this applies to a bug task (create_task with kind "bug")`);
    return t;
  }

  /** The bug part of a task, or null for a feature. */
  view(task_id: string): BugView | null {
    const r = this.db.prepare("SELECT kind, hotfix, repro_dispatch_id, repro_waived_reason, root_cause FROM tasks WHERE task_id=?").get(task_id) as any;
    if (!r || r.kind !== "bug") return null;
    const reproduction: ReproState = r.repro_dispatch_id ? "recorded" : r.repro_waived_reason ? "waived" : "missing";
    return { hotfix: !!r.hotfix, reproduction, repro_dispatch_id: r.repro_dispatch_id ?? null, cannot_reproduce_reason: r.repro_waived_reason ?? null, root_cause: r.root_cause ?? null };
  }

  /**
   * The proof that the bug exists: the test-authoring dispatch that wrote the failing test, and the test run that showed it red.
   * Both are read from the dispatch records, so the agent cannot claim a result it does not have.
   */
  recordReproduction(task_id: string, a: { test_dispatch_id: string; run_dispatch_id: string }) {
    const t = this.bug(task_id);
    if (t.stage !== "implementation") throw new WorkflowError(`the reproduction is recorded while the task is in 'implementation'; task is in '${t.stage}'`);
    const author = this.dispatch(a.test_dispatch_id, task_id);
    if (author.kind !== "test-authoring") throw new WorkflowError(`dispatch ${a.test_dispatch_id} is a ${author.kind} dispatch, not a test-authoring one (dispatch_test_authoring_task)`);
    if (author.status !== "completed") throw new WorkflowError(`test-authoring dispatch ${a.test_dispatch_id} is ${author.status}${author.error ? `: ${author.error}` : ""}; it must complete first`);
    if (!author.frozen_files?.length) throw new WorkflowError(`dispatch ${a.test_dispatch_id} wrote no test files, so there is nothing to freeze`);
    const run = this.dispatch(a.run_dispatch_id, task_id);
    if (run.kind !== "test") throw new WorkflowError(`dispatch ${a.run_dispatch_id} is a ${run.kind} dispatch, not a test run (run_tests with expect_fail=true)`);
    if (run.status === "in-flight") throw new WorkflowError(`test run ${a.run_dispatch_id} is still running`);
    if (Date.parse(run.started_at) < Date.parse(author.finished_at ?? author.started_at))
      throw new WorkflowError(`test run ${a.run_dispatch_id} started before the test was written; run_tests again with expect_fail=true`);
    if (run.verdict !== "red")
      throw new WorkflowError(`the test run's verdict is '${run.verdict ?? "none"}', not 'red'. ${run.verdict === "vacuous" ? "The tests pass, so they do not show the bug: write a test that fails because of it." : run.verdict === "broken" ? "The suite could not run: fix the test so it compiles and runs, and fails on the bug." : "Run run_tests with expect_fail=true."}`);
    this.db.prepare("UPDATE tasks SET repro_dispatch_id=?, repro_waived_reason=NULL, updated_at=? WHERE task_id=?").run(a.test_dispatch_id, now(), task_id);
    return { task: this.wf.getTask(task_id), frozen_files: author.frozen_files, message: `Reproduction recorded: ${author.frozen_files.length} test file(s) are frozen and the fix dispatch will protect them. Start dispatch_coding_task with target_files set to the files the fix may touch.` };
  }

  /** The human says the bug cannot be reproduced. Not available in an autonomous run or for a hotfix; the fix then runs without a frozen test. */
  recordCannotReproduce(task_id: string, reason: string) {
    const t = this.bug(task_id);
    if (t.autonomous) throw new WorkflowError("an autonomous run never decides that a bug cannot be reproduced: park the task for the human instead");
    if (this.view(task_id)!.hotfix) throw new WorkflowError("a hotfix is never fixed without its reproduction test; write the failing test, or ask the human to turn this into a normal bug task");
    const why = squash(redactSecrets(reason ?? "").text);
    if (why.length < 10) throw new WorkflowError("give the human's reason for 'cannot reproduce' (at least a short sentence); it is logged");
    this.db.prepare("UPDATE tasks SET repro_waived_reason=?, repro_dispatch_id=NULL, updated_at=? WHERE task_id=?").run(why.slice(0, 500), now(), task_id);
    return { task: this.wf.getTask(task_id), message: "Recorded. The fix may now be dispatched without a frozen test; the AI review should say so, and the root cause note is the place to say what was learned." };
  }

  /** The root cause, parked as a learning candidate. A proposal only: it is written when the human approves it. */
  recordRootCause(task_id: string, a: { cause: string; would_have_caught_it?: string }) {
    const t = this.bug(task_id);
    const cause = squash(redactSecrets(a.cause ?? "").text);
    if (cause.length < 10) throw new WorkflowError("describe the root cause in a sentence or two");
    const caught = a.would_have_caught_it ? squash(redactSecrets(a.would_have_caught_it).text) : "";
    this.db.prepare("UPDATE tasks SET root_cause=?, updated_at=? WHERE task_id=?").run(cause.slice(0, 600), now(), task_id);
    const note = `Root cause of bug "${t.title}": ${cause}${caught ? ` Would have been caught by: ${caught}` : ""}`.slice(0, 590);
    let candidate: unknown = null, candidate_error: string | undefined;
    try { candidate = this.wf.candidates.record({ project_root: t.project_root, target: "learning", note, task_id }); }
    catch (e: any) { candidate_error = e.message; } // a refused duplicate must not lose the note on the task
    return { task: this.wf.getTask(task_id), candidate, ...(candidate_error ? { candidate_error } : {}), message: "Root cause noted on the task. It is also a memory candidate: the human decides whether it becomes a learning, a test or an ADR." };
  }

  private dispatch(id: string, task_id: string) {
    let m;
    try { m = readDispatchMeta(id); } catch { throw new WorkflowError(`unknown dispatch '${id}'`); }
    if (m.task_id !== task_id) throw new WorkflowError(`dispatch ${id} belongs to task ${m.task_id}, not ${task_id}`);
    return m;
  }
}

/** What dispatch_coding_task does for a bug task: freeze the proof, force a scope, add the fix rules. */
export interface FixGuard { frozen_from_dispatch?: string; instructions_prefix: string; scope_check: "fail" }

/**
 * Called by the dispatch server before a coding session starts, with a read-only Workflow. Null for a task it does not know or one that
 * is not a bug. Throws when a bug has no reproduction and no recorded reason, has no scope for a minimal fix, or is given another test to freeze.
 */
export function bugFixGuard(wf: Workflow, task_id: string, a: { target_files?: string[]; frozen_from_dispatch?: string }): FixGuard | null {
  let bug: BugView | null;
  try { bug = wf.bugs.view(task_id); } catch { return null; }
  if (!bug) return null;
  if (bug.reproduction === "missing")
    throw new WorkflowError(`task ${task_id} is a bug and has no reproduction yet, so no fix is dispatched. Write the failing test (dispatch_test_authoring_task), run_tests with expect_fail=true until the verdict is red, then record_bug_reproduction. If the human says it cannot be reproduced, record_cannot_reproduce with their reason.`);
  if (!a.target_files?.length) throw new WorkflowError("a bug fix needs target_files: the few files the fix may touch (scope_check is fail for a bug, so anything else is refused). Take them from the analysis of the cause.");
  if (bug.reproduction === "recorded" && a.frozen_from_dispatch && a.frozen_from_dispatch !== bug.repro_dispatch_id)
    throw new WorkflowError(`frozen_from_dispatch must be ${bug.repro_dispatch_id}, the recorded reproduction (or omit it: it is added for you)`);
  const frozen = bug.reproduction === "recorded" ? bug.repro_dispatch_id! : undefined;
  if (frozen) frozenFilesFrom(task_id, frozen); // the dispatch record must still hold the test files
  return { frozen_from_dispatch: frozen, instructions_prefix: BUG_FIX_INSTRUCTIONS, scope_check: "fail" };
}
