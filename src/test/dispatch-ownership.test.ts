import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";

const home = mkdtempSync(join(tmpdir(), "sdlc-owner-"));
process.env.SDLC_DATA_DIR = home;
process.env.SDLC_CONFIG = join(home, "config.json");

const store = await import("../plugins/sdlc/stores/dispatch-store.js");
const { getDispatch } = await import("../plugins/sdlc/dispatch/control.js");
const { startTestDispatch } = await import("../plugins/sdlc/dispatch/test-dispatch.js");
const { writeRawConfig, readRawConfig } = await import("../config/config-store.js");

const deadPid = () => spawnSync(process.execPath, ["-e", ""]).pid!;

function liveProcess() {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"]);
  const gone = new Promise<void>((r) => child.once("exit", () => r()));
  return { pid: child.pid!, stop: () => { child.kill(); return gone; } };
}

function put(id: string, over: Record<string, unknown>) {
  mkdirSync(store.dispatchDir(id), { recursive: true });
  store.writeDispatchRecord({ dispatch_id: id, kind: "coding", task_id: "t", platform: "p", project_root: "/my-api", status: "in-flight", started_at: new Date().toISOString(), ...over } as never);
}

test("a dispatch whose worker exited is left alone while the server that owns it is still running", async () => {
  const owner = liveProcess();
  put("d_000000a1", { pid: deadPid(), owner_pid: owner.pid });
  try {
    assert.equal(getDispatch("d_000000a1").status, "in-flight");
  } finally {
    await owner.stop();
  }
  const lost = getDispatch("d_000000a1");
  assert.equal(lost.status, "failed");
  assert.match(lost.error ?? "", /process lost/);
});

test("a queued dispatch belongs to its server until that server is gone", async () => {
  const owner = liveProcess();
  put("d_000000a2", { queued: true, owner_pid: owner.pid });
  try {
    assert.equal(getDispatch("d_000000a2").status, "in-flight");
  } finally {
    await owner.stop();
  }
  assert.match(getDispatch("d_000000a2").error ?? "", /lost while queued/);
});

test("a dispatch still being set up by another server is not called lost after the timeout", async () => {
  const owner = liveProcess();
  put("d_000000a3", { started_at: "2026-01-01T00:00:00.000Z", owner_pid: owner.pid });
  try {
    assert.equal(getDispatch("d_000000a3").status, "in-flight");
  } finally {
    await owner.stop();
  }
  assert.equal(getDispatch("d_000000a3").status, "failed");
});

test("a new dispatch records the process that owns it", async () => {
  const m = startTestDispatch("t", home, `"${process.execPath}" -e ""`);
  assert.equal((store.readDispatchRecord(m.dispatch_id) as { owner_pid?: number }).owner_pid, process.pid);
  while (getDispatch(m.dispatch_id).status === "in-flight") await new Promise((r) => setTimeout(r, 20));
});

test("dispatch records and config are replaced as a whole file, never rewritten in place", () => {
  put("d_000000a4", {});
  const file = store.metaFile("d_000000a4");
  const before = statSync(file, { bigint: true }).ino;
  put("d_000000a4", { summary: "again" });
  assert.notEqual(statSync(file, { bigint: true }).ino, before);
  assert.deepEqual(readdirSync(store.dispatchDir("d_000000a4")), ["meta.json"]);

  writeRawConfig({ default_platform: "claude" });
  const first = statSync(process.env.SDLC_CONFIG!, { bigint: true }).ino;
  writeRawConfig({ default_platform: "copilot" });
  assert.notEqual(statSync(process.env.SDLC_CONFIG!, { bigint: true }).ino, first);
  assert.equal(readRawConfig().default_platform, "copilot");
});
