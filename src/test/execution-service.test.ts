import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startExecution, type ExecutionJob, type LiveRecord } from "../ai-factory-core/execution/service.js";
import { localRuntime } from "../ai-runtime-adapter/runtime/local.js";

const dir = mkdtempSync(join(tmpdir(), "sdlc-svc-"));
const script = (name: string, body: string) => { const p = join(dir, name); writeFileSync(p, body); return p; };

interface Rec extends LiveRecord { name: string; seen?: string; output?: string }

function job(file: string, over: Partial<ExecutionJob<Rec>> = {}) {
  const meta: Rec = { name: "r1", status: "in-flight", started_at: new Date().toISOString() };
  const saved: string[] = [];
  const calls: string[] = [];
  let done!: () => void;
  const finished = new Promise<void>((r) => { done = r; });
  const j: ExecutionJob<Rec> = {
    meta, runtime: localRuntime, timeoutMinutes: 1, maxCapture: 1_000_000,
    process: () => ({ command: process.execPath, args: [file], cwd: dir, shell: false }),
    describeError: (e) => String((e as Error).message),
    save: (m) => { saved.push(m.status); },
    started: () => { calls.push("started"); },
    fill: (m, o) => { calls.push("fill"); m.output = o.stdout.trim(); m.seen = "yes"; },
    review: async () => { calls.push("review"); return { rejected: false }; },
    settled: async () => { calls.push("settled"); },
    finished: () => { calls.push("finished"); done(); },
    ...over,
  };
  return { j, meta, saved, calls, finished };
}

test("a clean run is saved as completed with its output, exit code and timings, and the hooks run in order", async () => {
  const t = job(script("ok.mjs", `console.log("hello");`));
  const h = await startExecution(t.j);
  assert.ok(h.pid);
  await t.finished;
  assert.equal(t.meta.status, "completed");
  assert.equal(t.meta.output, "hello");
  assert.equal(t.meta.exit_code, 0);
  assert.ok(t.meta.finished_at && t.meta.duration_ms !== undefined);
  assert.equal(t.meta.pid, h.pid);
  assert.deepEqual(t.calls, ["started", "fill", "review", "settled", "finished"]);
  assert.equal(t.saved.at(-1), "completed");
});

test("a rejecting review or a non-zero exit is saved as failed", async () => {
  const a = job(script("ok2.mjs", `console.log("x");`), { review: async () => ({ rejected: true }) });
  await startExecution(a.j); await a.finished;
  assert.equal(a.meta.status, "failed");
  const b = job(script("bad.mjs", `process.exit(3);`));
  await startExecution(b.j); await b.finished;
  assert.equal(b.meta.status, "failed");
  assert.equal(b.meta.exit_code, 3);
});

test("a run that overruns its time is killed and records why", async () => {
  const t = job(script("hang.mjs", `setInterval(() => {}, 1000);`), { timeoutMinutes: 0.005 });
  await startExecution(t.j); await t.finished;
  assert.equal(t.meta.status, "failed");
  assert.match(t.meta.error ?? "", /timed out after/);
});

test("a prepare step that throws saves a failed record and rethrows", async () => {
  const t = job(script("never.mjs", `console.log("no");`), { prepare: async () => { throw new Error("no profile"); } });
  await assert.rejects(startExecution(t.j), /no profile/);
  assert.equal(t.meta.status, "failed");
  assert.equal(t.meta.error, "no profile");
  assert.ok(t.meta.finished_at);
  assert.equal(t.saved.at(-1), "failed");
  assert.deepEqual(t.calls, []);
});

test("the prepare step can pause the clock, and a kill from it records the reason", async () => {
  let reason = "";
  const t = job(script("hang2.mjs", `setInterval(() => {}, 1000);`), { prepare: async (ctl) => { reason = "stopped by test"; setTimeout(() => ctl.kill(reason), 200); } });
  await startExecution(t.j); await t.finished;
  assert.equal(t.meta.error, "stopped by test");
  assert.equal(t.meta.status, "failed");
});
