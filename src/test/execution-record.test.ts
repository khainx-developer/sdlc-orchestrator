import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "sdlc-er-"));
process.env.SDLC_DATA_DIR = dir;

const { readDispatchRecord, writeDispatchRecord, metaFile, dispatchDir } = await import("../plugins/sdlc/stores/dispatch-store.js");
const { toExecutionRecord, fromExecutionRecord } = await import("../plugins/sdlc/stores/dispatch-record.js");
const { isExecutionRecord } = await import("../ai-factory-core/execution/record.js");

const oldShape = {
  dispatch_id: "d_00000001", kind: "coding", task_id: "t-1", platform: "claude", model: "m-1", model_source: "named on the call",
  project_root: "/r", status: "completed", started_at: "2026-01-01T00:00:00Z", finished_at: "2026-01-01T00:01:00Z", duration_ms: 60000,
  exit_code: 0, output: "done", branch: "story/x", skill_version: "3", files_changed: ["a.ts"], usage: { source: "reported", input_tokens: 1, output_tokens: 2 },
  restrictions: { applied: ["deny-read"], not_enforced: [] }, read_only_violation: ["b.ts"], rotated_from: [{ dispatch_id: "d_00000000", platform: "x", reason: "limit" }],
};

function put(id: string, body: unknown) {
  mkdirSync(dispatchDir(id), { recursive: true });
  writeFileSync(metaFile(id), JSON.stringify(body));
}

test("an old meta.json and the same record in the new shape read the same", () => {
  put("d_00000001", oldShape);
  const fromOld = readDispatchRecord("d_00000001");
  put("d_00000002", { ...toExecutionRecord(oldShape as never), id: "d_00000002" });
  const fromNew = readDispatchRecord("d_00000002");
  assert.deepEqual({ ...fromNew, dispatch_id: "d_00000001" }, fromOld);
  assert.deepEqual(fromOld, oldShape);
});

test("the store writes the new shape and keeps the plugin's fields in metadata only", () => {
  writeDispatchRecord(oldShape as never);
  const raw = JSON.parse(readFileSync(metaFile("d_00000001"), "utf8"));
  assert.ok(isExecutionRecord(raw));
  assert.equal(raw.id, "d_00000001");
  assert.equal(raw.status, "completed");
  assert.equal(raw.worker.platform, "claude");
  assert.equal(raw.enforcement?.applied[0], "deny-read");
  for (const k of ["task_id", "kind", "branch", "skill_version", "dispatch_id", "platform"]) assert.equal(k in raw, false, k);
  assert.equal(raw.metadata.task_id, "t-1");
  assert.equal(raw.metadata.branch, "story/x");
  assert.deepEqual(readDispatchRecord("d_00000001"), oldShape);
});

test("statuses the core does not have survive a round trip", () => {
  for (const status of ["in-flight", "waiting_for_developer", "paused", "failed"] as const) {
    const m = { ...oldShape, status, finished_at: undefined } as never;
    const rec = toExecutionRecord(m);
    assert.equal(fromExecutionRecord(rec).status, status);
  }
  assert.equal(toExecutionRecord({ ...oldShape, status: "paused" } as never).status, "running");
});
