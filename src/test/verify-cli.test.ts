import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";

const dir = mkdtempSync(join(tmpdir(), "sdlc-vc-"));
const data = join(dir, "data");
mkdirSync(data);
process.env.SDLC_DATA_DIR = data;
process.env.SDLC_CONFIG = join(dir, "config.json");
writeFileSync(process.env.SDLC_CONFIG, JSON.stringify({ default_platform: "claude", platforms: {}, projects: {} }));
const repo = join(dir, "my-api");
mkdirSync(repo);

const { verifyCommand } = await import("../cli/commands/verify.js");
const { dispatchDir, metaFile } = await import("../plugins/sdlc/stores/dispatch-store.js");
const { updateVerifyState, verifyFile, ensureProfileDir, profileDir } = await import("../plugins/sdlc/stores/verify-state.js");

const live: ChildProcess[] = [];
after(() => { for (const c of live) c.kill(); });

function session(id: string, over: Record<string, unknown> = {}) {
  mkdirSync(dispatchDir(id), { recursive: true });
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore", windowsHide: true });
  live.push(child);
  writeFileSync(metaFile(id), JSON.stringify({ dispatch_id: id, kind: "verify", task_id: "T-cli", platform: "w", project_root: repo, status: "in-flight", started_at: new Date().toISOString(), pid: child.pid, ...over }));
  updateVerifyState(id, (s) => { s.key_sha256 = createHash("sha256").update("k").digest("hex"); s.handovers.push({ n: 1, reason: "log in with MFA", requested_at: new Date().toISOString(), outcome: "open" }); });
}

function capture<T>(fn: () => T): { result: T; out: string; err: string } {
  const o = console.log, e = console.error;
  let out = "", err = "";
  console.log = (...a: unknown[]) => { out += a.join(" ") + "\n"; };
  console.error = (...a: unknown[]) => { err += a.join(" ") + "\n"; };
  try { return { result: fn(), out, err }; } finally { console.log = o; console.error = e; }
}

test("AC9 TTY: done, pause, resume and profile clear refuse without a terminal and change nothing", () => {
  const id = "d_c0000001";
  session(id);
  const before = readFileSync(verifyFile(id), "utf8");
  ensureProfileDir(repo);
  for (const argv of [["done", id], ["pause", id], ["resume", id], ["profile", "clear", "--repo", repo]]) {
    const r = capture(() => verifyCommand(argv, false));
    assert.notEqual(r.result, 0, argv.join(" "));
    assert.match(r.err, /interactive terminal/);
  }
  assert.equal(readFileSync(verifyFile(id), "utf8"), before);
  assert.ok(existsSync(profileDir(repo)));
});

test("done with a TTY closes the open handover as the developer", () => {
  const id = "d_c0000002";
  session(id);
  const r = capture(() => verifyCommand(["done", id, "--note", "logged in"], true));
  assert.equal(r.result, 0, r.err);
  const s = JSON.parse(readFileSync(verifyFile(id), "utf8"));
  assert.equal(s.handovers[0].outcome, "done");
  assert.equal(s.handovers[0].note, "logged in");
  assert.equal(capture(() => verifyCommand(["done", id], true)).result, 1);
  assert.equal(capture(() => verifyCommand(["done", "nope"], true)).result, 1);
});

test("pause and resume with a TTY", () => {
  const id = "d_c0000003";
  session(id);
  updateVerifyState(id, (s) => { s.handovers[0].outcome = "done"; });
  assert.equal(capture(() => verifyCommand(["pause", id], true)).result, 0);
  assert.equal(JSON.parse(readFileSync(verifyFile(id), "utf8")).paused, true);
  assert.equal(capture(() => verifyCommand(["resume", id], true)).result, 0);
  assert.equal(JSON.parse(readFileSync(verifyFile(id), "utf8")).paused, false);
});

test("status works without a terminal and shows the reason", () => {
  const id = "d_c0000004";
  session(id);
  const r = capture(() => verifyCommand(["status", id], false));
  assert.equal(r.result, 0, r.err);
  assert.match(r.out, /waiting_for_developer/);
  assert.match(r.out, /log in with MFA/);
  assert.match(r.out, new RegExp(`verify done ${id}`));
  assert.equal(capture(() => verifyCommand(["status", "d_ffffffff"], false)).result, 1);
});

test("profile clear: needs --repo, refused while a session of the repo runs, removes the folder otherwise", () => {
  assert.equal(capture(() => verifyCommand(["profile", "clear"], true)).result, 1);
  ensureProfileDir(repo);
  const r = capture(() => verifyCommand(["profile", "clear", "--repo", repo], true));
  assert.equal(r.result, 1);
  assert.match(r.err, /is running in this repo/);
  assert.ok(existsSync(profileDir(repo)));
  for (const id of ["d_c0000001", "d_c0000002", "d_c0000003", "d_c0000004"]) writeFileSync(metaFile(id), JSON.stringify({ dispatch_id: id, kind: "verify", task_id: "T-cli", platform: "w", project_root: repo, status: "completed", started_at: new Date().toISOString() }));
  const ok = capture(() => verifyCommand(["profile", "clear", "--repo", repo], true));
  assert.equal(ok.result, 0, ok.err);
  assert.ok(!existsSync(profileDir(repo)));
});

test("F5 status with no id lists the running verify sessions and says so when none run", () => {
  const none = capture(() => verifyCommand(["status"], false));
  assert.equal(none.result, 0, none.err);
  assert.match(none.out, /no running verify sessions/);
  const id = "d_c0000005";
  const secretText = "sk-" + "y".repeat(30);
  session(id);
  updateVerifyState(id, (s) => { s.handovers[0].reason = `log in with ${secretText}`; });
  const r = capture(() => verifyCommand(["status"], false));
  assert.equal(r.result, 0, r.err);
  assert.match(r.out, new RegExp(id));
  assert.match(r.out, /T-cli/);
  assert.match(r.out, /waiting_for_developer/);
  assert.match(r.out, /REDACTED/);
  assert.ok(!r.out.includes(secretText));
});
