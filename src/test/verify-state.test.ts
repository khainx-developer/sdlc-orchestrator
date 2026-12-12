import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DispatchStatus } from "../plugins/sdlc/stores/dispatch-store.js";

const dir = mkdtempSync(join(tmpdir(), "sdlc-vst-"));
process.env.SDLC_DATA_DIR = dir;

const { isRunning } = await import("../plugins/sdlc/stores/dispatch-store.js");
const {
  effectiveStatus,
  expiredDeadline,
  ensureProfileDir,
  profileDir,
  updateVerifyState,
  readVerifyState,
} = await import("../plugins/sdlc/stores/verify-state.js");
const { repoKey } = await import("../shared/paths.js");
const { worktreePath } = await import("../plugins/sdlc/dispatch/checkout.js");
const { usageSummary } = await import("../plugins/sdlc/stores/usage.js");
const { dispatchDir, metaFile } = await import("../plugins/sdlc/stores/dispatch-store.js");

const repo = join(dir, "my-api");
mkdirSync(repo, { recursive: true });

test("isRunning", () => {
  for (const s of ["in-flight", "waiting_for_developer", "paused"] as DispatchStatus[]) assert.equal(isRunning(s), true);
  for (const s of ["completed", "failed"] as DispatchStatus[]) assert.equal(isRunning(s), false);
});

test("effectiveStatus precedence", () => {
  const base = {
    dispatch_id: "d_00000001",
    kind: "verify" as const,
    task_id: "T1",
    platform: "x",
    project_root: repo,
    status: "in-flight" as const,
    started_at: new Date().toISOString(),
  };
  const open = { key_sha256: "k", handovers: [{ n: 1, reason: "r", requested_at: new Date().toISOString(), outcome: "open" as const }], paused: false, waited_ms: 0 };
  assert.equal(effectiveStatus({ ...base, status: "failed" }, open), "failed");
  assert.equal(effectiveStatus({ ...base, status: "completed" }, open), "completed");
  assert.equal(effectiveStatus(base, open), "waiting_for_developer");
  assert.equal(effectiveStatus(base, { ...open, handovers: [], paused: true }), "paused");
  assert.equal(effectiveStatus(base, null), "in-flight");
});

test("expiredDeadline", () => {
  const meta = {
    dispatch_id: "d_00000001",
    kind: "verify" as const,
    task_id: "T1",
    platform: "x",
    project_root: repo,
    status: "in-flight" as const,
    started_at: new Date().toISOString(),
    verify: { url: "https://app.example.test", headed: true, criteria: [], requirement_version: 1, evidence_dir: "", profile_label: "my-api", handover_count: 0, handover_timeout_minutes: 0.01 },
  };
  const old = new Date(Date.now() - 120_000).toISOString();
  const open = { key_sha256: "k", handovers: [{ n: 1, reason: "log in", requested_at: old, outcome: "open" as const }], paused: false, waited_ms: 0 };
  assert.match(expiredDeadline(meta, open, Date.now()) ?? "", /handover timed out after 0\.01 min waiting for the developer: "log in"/);
  const paused = { key_sha256: "k", handovers: [], paused: true, paused_at: old, waited_ms: 0 };
  assert.equal(expiredDeadline(meta, paused, Date.now()), "paused too long");
  const fresh = { key_sha256: "k", handovers: [{ n: 1, reason: "x", requested_at: new Date().toISOString(), outcome: "open" as const }], paused: false, waited_ms: 0 };
  assert.equal(expiredDeadline(meta, fresh, Date.now()), null);
});

test("repoKey matches worktreePath scheme", () => {
  const key = repoKey(repo);
  assert.ok(worktreePath(repo, "T-x").includes(join("worktrees", key)));
});

test("updateVerifyState accumulates handovers", () => {
  const id = "d_abcdef01";
  mkdirSync(dispatchDir(id), { recursive: true });
  updateVerifyState(id, (s) => { s.key_sha256 = "abc"; s.handovers.push({ n: 1, reason: "a", requested_at: "t1", outcome: "done" }); });
  updateVerifyState(id, (s) => { s.handovers.push({ n: 2, reason: "b", requested_at: "t2", outcome: "done" }); });
  assert.equal(readVerifyState(id)!.handovers.length, 2);
});

test("profile dir is owner-only on unix", () => {
  ensureProfileDir(repo);
  if (process.platform !== "win32") {
    const mode = statSync(profileDir(repo)).mode & 0o777;
    assert.equal(mode, 0o700);
  }
});

test("usage skips waiting or paused verify; completed verify by_kind", () => {
  const writeMeta = (id: string, extra: object) => {
    mkdirSync(dispatchDir(id), { recursive: true });
    writeFileSync(metaFile(id), JSON.stringify({
      dispatch_id: id, kind: "verify", task_id: "T-u", platform: "x", project_root: repo,
      status: "completed", started_at: new Date().toISOString(), finished_at: new Date().toISOString(),
      duration_ms: 5000, waited_ms: 2000, usage: { source: "estimated", input_tokens: 100, output_tokens: 50 },
      ...extra,
    }));
  };
  writeMeta("d_b0000001", { status: "waiting_for_developer" });
  writeMeta("d_b0000002", { status: "paused" });
  writeMeta("d_b0000003", {});
  const sum = usageSummary({ taskId: "T-u" });
  assert.equal(sum.total.dispatches, 1);
  assert.equal(sum.by_kind.verify?.dispatches, 1);
  assert.equal(sum.by_kind.verify?.duration_ms, 5000);
});