import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, utimesSync, writeFileSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const home = mkdtempSync(join(tmpdir(), "sdlc-scan-"));
process.env.SDLC_DATA_DIR = home;

const store = await import("../plugins/sdlc/stores/dispatch-store.js");

const old = new Date(Date.now() - 60_000);

function put(id: string, over: Record<string, unknown> = {}, age: Date | null = old) {
  mkdirSync(store.dispatchDir(id), { recursive: true });
  store.writeDispatchRecord({
    dispatch_id: id, kind: "coding", task_id: "task_a", platform: "p", project_root: "/my-api", status: "completed",
    started_at: "2026-01-01T00:00:00.000Z", finished_at: "2026-01-01T00:01:00.000Z", ...over,
  } as never);
  if (age) utimesSync(store.metaFile(id), age, age);
}

test("a scan with no dispatch folder is empty", () => {
  assert.deepEqual(store.allDispatches(), []);
  assert.equal(store.latestDispatch("task_a", "coding"), null);
});

test("a scan sees a new, changed and removed dispatch", () => {
  put("d_00000001");
  put("d_00000002", { task_id: "task_b" });
  assert.deepEqual(store.allDispatches().map((m) => m.dispatch_id).sort(), ["d_00000001", "d_00000002"]);
  put("d_00000001", { status: "failed", error: "boom" });
  assert.equal(store.allDispatches().find((m) => m.dispatch_id === "d_00000001")!.status, "failed");
  rmSync(store.dispatchDir("d_00000002"), { recursive: true });
  assert.deepEqual(store.allDispatches().map((m) => m.dispatch_id), ["d_00000001"]);
});

test("a corrupt or half-written file is skipped, then read once it is fixed", () => {
  put("d_00000003");
  const file = store.metaFile("d_00000003");
  const good = readFileSync(file, "utf8");
  writeFileSync(file, "{ not json");
  utimesSync(file, old, old);
  assert.equal(store.allDispatches().some((m) => m.dispatch_id === "d_00000003"), false);
  writeFileSync(file, good);
  assert.equal(store.allDispatches().some((m) => m.dispatch_id === "d_00000003"), true);
});

test("an unchanged old file is not read again, and a recent one always is", () => {
  put("d_00000004", { summary: "aaaa" });
  assert.equal(store.allDispatches().find((m) => m.dispatch_id === "d_00000004")!.summary, "aaaa");
  const file = store.metaFile("d_00000004");
  const before = readFileSync(file, "utf8");
  writeFileSync(file, before.replace("aaaa", "bbbb"));
  utimesSync(file, old, old);
  
  assert.equal(statSync(file).size, Buffer.byteLength(before));
  assert.equal(store.allDispatches().find((m) => m.dispatch_id === "d_00000004")!.summary, "aaaa");

  put("d_00000005", { summary: "aaaa" }, null);
  assert.equal(store.allDispatches().find((m) => m.dispatch_id === "d_00000005")!.summary, "aaaa");
  const f5 = store.metaFile("d_00000005");
  writeFileSync(f5, readFileSync(f5, "utf8").replace("aaaa", "cccc"));
  assert.equal(store.allDispatches().find((m) => m.dispatch_id === "d_00000005")!.summary, "cccc");
});

test("a caller that edits a returned record does not change the next scan", () => {
  put("d_00000006", { summary: "keep" });
  const first = store.allDispatches().find((m) => m.dispatch_id === "d_00000006")!;
  first.summary = "changed";
  assert.equal(store.allDispatches().find((m) => m.dispatch_id === "d_00000006")!.summary, "keep");
});

test("latestDispatch and dispatchesSince keep their rules", () => {
  put("d_00000007", { task_id: "task_c", finished_at: "2026-02-01T00:00:00.000Z", started_at: "2026-02-01T00:00:00.000Z" });
  put("d_00000008", { task_id: "task_c", finished_at: "2026-03-01T00:00:00.000Z", started_at: "2026-03-01T00:00:00.000Z" });
  put("d_00000009", { task_id: "task_c", status: "in-flight", finished_at: undefined, started_at: "2026-04-01T00:00:00.000Z" });
  assert.equal(store.latestDispatch("task_c", "coding")!.dispatch_id, "d_00000008");
  assert.equal(store.latestDispatch("task_c", "analysis"), null);
  assert.deepEqual(store.dispatchesSince("2026-03-01T00:00:00.000Z", ["task_c"]).map((m) => m.dispatch_id).sort(), ["d_00000008", "d_00000009"]);
  assert.deepEqual(store.dispatchesSince("2026-01-01T00:00:00.000Z", []), []);
});

test("a scan of 400 dispatches with big outputs stays fast once warm", () => {
  const big = "x".repeat(20_000);
  for (let i = 0; i < 400; i++) put(`d_${(0x10000000 + i).toString(16)}`, { task_id: `task_${i % 20}`, output: big });
  store.allDispatches();
  const t = process.hrtime.bigint();
  for (let i = 0; i < 20; i++) store.allDispatches();
  const ms = Number(process.hrtime.bigint() - t) / 1e6 / 20;
  assert.ok(ms < 150, `a warm scan took ${ms.toFixed(1)} ms`);
});
