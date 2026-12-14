import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync, existsSync, readdirSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, relative } from "node:path";
import { execFileSync } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

const dir = mkdtempSync(join(tmpdir(), "sdlc-vs-"));
const data = join(dir, "data");
mkdirSync(data);
process.env.SDLC_DATA_DIR = data;
delete process.env.SDLC_AUTOPILOT;

const distDir = resolve(import.meta.dirname, "..");
process.env.SDLC_TEST_DIST = distDir;

const worker = join(dir, "worker.mjs");
writeFileSync(worker, `
import { readFileSync, writeFileSync, mkdirSync, appendFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { pathToFileURL } from "node:url";
import { execFileSync } from "node:child_process";
const env = process.env;
const vs = await import(pathToFileURL(join(env.SDLC_TEST_DIST, "plugins", "sdlc", "dispatch", "verify-session.js")).href);
const id = env.SDLC_VERIFY_DISPATCH_ID, key = env.SDLC_VERIFY_KEY, out = env.SDLC_VERIFY_OUTPUT_DIR;
const marks = env.SDLC_TEST_MARKS;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const mark = (name, body) => writeFileSync(join(marks, name), body ?? String(Date.now()));
const BT = String.fromCharCode(96);
const behaviour = env.SDLC_TEST_BEHAVIOUR;
const secret = env.SDLC_TEST_SECRET ?? "";
mark("started");
writeFileSync(join(marks, "env.json"), JSON.stringify({ env: Object.keys(env), key, prompt: readFileSync(process.argv[2], "utf8"), cwd: process.cwd() }));
function evidence(n) { const f = join(out, "ac" + n + ".png"); writeFileSync(f, "png"); return f; }
function doc(skip, note) {
  const lines = ["# Verification: demo", "", "## Summary", "", "## Criteria"];
  for (const n of (env.SDLC_TEST_IDS ?? "1,2,3").split(",").map(Number)) {
    if (n === skip) continue;
    lines.push("- **AC" + n + "** — met — " + (note ?? "observed ok") + " — evidence: " + BT + evidence(n) + BT);
  }
  lines.push("", "## Manual steps", "- forged step", "", "## Defects found", "- none");
  return "<<<ARTIFACT\\n" + lines.join("\\n") + "\\nARTIFACT>>>";
}
async function handover(reason) {
  const { handover: n } = vs.requestHandover(id, key, reason);
  mark("requested");
  for (;;) { const r = await vs.awaitHandover(id, key, n, 500); if (r.state !== "still_waiting") return r; }
}
if (behaviour === "ok") console.log(doc());
else if (behaviour === "handover") {
  const r = await handover(env.SDLC_TEST_REASON ?? "log in with MFA");
  if (r.state === "done") { mark("post"); console.log(doc()); }
} else if (behaviour === "pause") {
  for (let i = 0; i < 40; i++) {
    for (;;) { const c = await vs.checkpoint(id, key, 300); if (c.state === "stop") process.exit(3); if (c.state === "go") break; }
    appendFileSync(join(marks, "actions.log"), String(Date.now()) + "\\n");
    await sleep(100);
  }
  console.log(doc());
} else if (behaviour === "sleep") { await sleep(Number(env.SDLC_TEST_SLEEP)); console.log(doc()); }
else if (behaviour === "write-repo") { mkdirSync(dirname(env.SDLC_TEST_WRITE), { recursive: true }); writeFileSync(env.SDLC_TEST_WRITE, "x"); console.log(doc()); }
else if (behaviour === "commit") {
  execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "--allow-empty", "-q", "-m", "sneaky"], { cwd: env.SDLC_TEST_REPO });
  console.log(doc());
} else if (behaviour === "secret") {
  console.log("token " + secret);
  await sleep(80);
  console.error("err " + secret);
  const r = await handover("log in with " + secret);
  if (r.state === "done") console.log(doc(0, "saw " + secret));
} else if (behaviour === "bad-doc") console.log(doc(2));
else if (behaviour === "open-exit") { vs.requestHandover(id, key, "never finished"); }
else if (behaviour === "playwright") {
  mkdirSync(".playwright-mcp", { recursive: true });
  writeFileSync(join(".playwright-mcp", "x.png"), "x");
  console.log(doc());
}
`);

const cfgPath = join(dir, "config.json");
process.env.SDLC_CONFIG = cfgPath;

const app: Server = createServer((_q, r) => r.end("ok"));
await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
const url = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;

const repo = join(dir, "my-api");
mkdirSync(repo);

function writeCfg(project: Record<string, unknown> = {}, top: Record<string, unknown> = {}) {
  writeFileSync(cfgPath, JSON.stringify({
    default_platform: "w", require_model: false,
    platforms: {
      w: { command: process.execPath, args: [worker, "{prompt_file}"], prompt_via: "file", mcp_client: true },
      plain: { command: process.execPath, args: [worker, "{prompt_file}"], prompt_via: "file" },
    },
    projects: { [repo]: { verify_url: url, ...project } },
    ...top,
  }));
}
writeCfg();

const git = (...a: string[]) => execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...a], { cwd: repo, encoding: "utf8" }).trim();
git("init", "-q", "-b", "main");
writeFileSync(join(repo, "a.txt"), "a");
git("add", "-A");
git("commit", "-q", "-m", "init");
git("branch", "story/v1");

const { startVerify, requestHandover, awaitHandover, checkpoint, signalHandoverDone, pauseVerify, resumeVerify, clearProfile } = await import("../plugins/sdlc/dispatch/verify-session.js");
const { getDispatch, cancelDispatch } = await import("../plugins/sdlc/dispatch/runner.js");
const { isRunning, readDispatchMeta, metaFile, dispatchDir } = await import("../plugins/sdlc/stores/dispatch-store.js");
const { extractAcceptanceCriteria } = await import("../shared/criteria.js");
const { evidenceDir, profileDir, readVerifyState, verifyFile } = await import("../plugins/sdlc/stores/verify-state.js");

const reader = { verifyContext: () => ({ criteria: ["AC1: first thing works", "AC2: second thing works", "AC3: third thing works"], requirement_version: 1, autonomous: false }) };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let seq = 0;
const taskId = () => `T-vs-${++seq}`;
const setKeys = new Set<string>();

function setEnv(o: Record<string, string>) {
  for (const k of setKeys) delete process.env[k];
  setKeys.clear();
  for (const [k, v] of Object.entries(o)) { process.env[k] = v; setKeys.add(k); }
}

function marksDir() {
  const d = join(dir, `marks-${++seq}`);
  mkdirSync(d);
  return d;
}

const dispatchIds = () => (existsSync(join(data, "dispatches")) ? readdirSync(join(data, "dispatches")) : []);

async function begin(behaviour: string, env: Record<string, string> = {}, over: Record<string, unknown> = {}) {
  const marks = marksDir();
  setEnv({ SDLC_TEST_BEHAVIOUR: behaviour, SDLC_TEST_MARKS: marks, ...env });
  const task_id = (over.task_id as string) ?? taskId();
  const r = await startVerify({ task_id, project_root: repo, branch: "story/v1", platform: "w", reader, intervalMs: 100, readyTimeoutMs: 3000, ...over });
  return { ...r, marks, task_id };
}

async function settle(id: string, ms = 30_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (!isRunning(readDispatchMeta(id).status)) return getDispatch(id); await sleep(50); }
  throw new Error("dispatch never finished");
}

async function until(id: string, status: string, ms = 15_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (getDispatch(id).status === status) return; await sleep(50); }
  throw new Error(`dispatch never reached ${status}`);
}

async function untilFile(file: string, ms = 15_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (existsSync(file)) return; await sleep(50); }
  throw new Error(`${file} never appeared`);
}

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

async function gone(pid: number, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (!alive(pid)) return true; await sleep(50); }
  return false;
}

function listing(root: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.name === ".git") continue;
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p); else out.push(relative(root, p));
    }
  };
  walk(root);
  return out.sort();
}

const secret = () => "sk-" + "x".repeat(30);

after(() => {
  for (const id of dispatchIds()) { try { cancelDispatch(id); } catch { /* already finished */ } }
  app.close();
});

test("AC1 start: a configured repo starts a verify dispatch", async () => {
  writeCfg();
  const r = await begin("ok");
  assert.match(r.dispatch_id, /^d_[0-9a-f]{8}$/);
  const m = getDispatch(r.dispatch_id);
  assert.equal(m.kind, "verify");
  assert.equal(m.status, "in-flight");
  assert.equal(m.verify?.criteria.length, 3);
  assert.equal(r.profile, "my-api");
  const done = await settle(r.dispatch_id);
  assert.equal(done.status, "completed", done.error);
  assert.match(done.artifact ?? "", /## Criteria/);
  assert.doesNotMatch(done.artifact ?? "", /forged step/);
});

test("AC19 missing url: refused before any dispatch folder or worker run", async () => {
  writeFileSync(cfgPath, JSON.stringify({ default_platform: "w", require_model: false, platforms: { w: { command: process.execPath, args: [worker, "{prompt_file}"], prompt_via: "file", mcp_client: true } } }));
  const before = dispatchIds();
  const marks = marksDir();
  setEnv({ SDLC_TEST_BEHAVIOUR: "ok", SDLC_TEST_MARKS: marks });
  await assert.rejects(startVerify({ task_id: taskId(), project_root: repo, branch: "story/v1", reader }), /verify_url/);
  assert.deepEqual(dispatchIds(), before);
  assert.equal(existsSync(join(marks, "started")), false);
  writeCfg();
});

test("AC19 unreachable app: refused before the worker runs, naming verify_start_command", async () => {
  const closed = createServer();
  await new Promise<void>((r) => closed.listen(0, "127.0.0.1", r));
  const dead = (closed.address() as AddressInfo).port;
  await new Promise((r) => closed.close(r));
  writeCfg({ verify_url: `http://127.0.0.1:${dead}` });
  const marks = marksDir();
  setEnv({ SDLC_TEST_BEHAVIOUR: "ok", SDLC_TEST_MARKS: marks });
  await assert.rejects(startVerify({ task_id: taskId(), project_root: repo, branch: "story/v1", platform: "w", reader, intervalMs: 100, readyTimeoutMs: 600 }), /verify_start_command/);
  await sleep(300);
  assert.equal(existsSync(join(marks, "started")), false);
  writeCfg();
});

test("AC19 start command: runs in the worktree, build output before readiness is ignored, process is gone after finish", async () => {
  const server = join(dir, "app-server.mjs");
  writeFileSync(server, `
import { createServer } from "node:http";
import { writeFileSync } from "node:fs";
writeFileSync("build.log", "built");
writeFileSync(process.argv[3], JSON.stringify({ pid: process.pid, cwd: process.cwd() }));
createServer((q, r) => r.end("ok")).listen(Number(process.argv[2]), "127.0.0.1");
`);
  const probe = createServer();
  await new Promise<void>((r) => probe.listen(0, "127.0.0.1", r));
  const port = (probe.address() as AddressInfo).port;
  await new Promise((r) => probe.close(r));
  const info = join(dir, "app-info.json");
  const token = "sk-" + "q".repeat(30);
  writeCfg({ verify_url: `http://127.0.0.1:${port}`, verify_start_command: `"${process.execPath}" "${server}" ${port} "${info}" --token ${token}` });
  const r = await begin("ok", {}, { readyTimeoutMs: 15_000 });
  const done = await settle(r.dispatch_id);
  assert.equal(done.status, "completed", done.error);
  const started = JSON.parse(readFileSync(info, "utf8"));
  assert.equal(realpathSync(started.cwd), realpathSync(repo));
  assert.equal(await gone(started.pid), true, "the start command is stopped after finish");
  assert.equal(existsSync(join(repo, "build.log")), true);
  const prompt = JSON.parse(readFileSync(join(r.marks, "env.json"), "utf8")).prompt as string;
  assert.ok(!prompt.includes(token));
  rmBuildLog();
  writeCfg();
});

function rmBuildLog() {
  try { execFileSync(process.execPath, ["-e", `require("fs").rmSync(${JSON.stringify(join(repo, "build.log"))}, { force: true })`]); } catch { /* absent */ }
}

test("refusals: no criteria, main, missing branch, platform without mcp_client", async () => {
  writeCfg();
  const before = dispatchIds();
  const base = { project_root: repo, platform: "w", reader };
  const none = { verifyContext: () => { throw new Error("no requirement with acceptance criteria for this task"); } };
  await assert.rejects(startVerify({ ...base, task_id: taskId(), branch: "story/v1", reader: none }), /no requirement with acceptance criteria for this task/);
  await assert.rejects(startVerify({ ...base, task_id: taskId(), branch: "main" }), /main/);
  await assert.rejects(startVerify({ ...base, task_id: taskId(), branch: "story/missing" }), /does not exist/);
  assert.equal(git("branch", "--list", "story/missing"), "");
  await assert.rejects(startVerify({ ...base, task_id: taskId(), branch: "story/v1", platform: "plain" }), /claude, copilot, w/);
  assert.deepEqual(dispatchIds(), before);
});

test("verify role: a model group picks the first member that can drive a browser; a model or platform on the call skips the group", async () => {
  writeCfg({}, { model_groups: { vg: [{ platform: "plain", model: "no-browser" }, { platform: "w", model: "group-model" }] }, verify: { model_group: "vg" } });
  const r = await begin("ok", {}, { platform: undefined });
  const done = await settle(r.dispatch_id);
  assert.equal(done.platform, "w");
  assert.equal(done.model, "group-model");
  const named = await begin("ok", {}, { platform: undefined, model: "on-the-call" });
  const namedDone = await settle(named.dispatch_id);
  assert.equal(namedDone.platform, "w");
  assert.equal(namedDone.model, "on-the-call");
  writeCfg({}, { verify: { platform: "w", model: "role-model" } });
  const role = await begin("ok", {}, { platform: undefined });
  const roleDone = await settle(role.dispatch_id);
  assert.equal(roleDone.platform, "w");
  assert.equal(roleDone.model, "role-model");
  writeCfg();
});

test("AC2 AC3 handover: waiting status with reason, then done resumes the worker", async () => {
  const r = await begin("handover");
  await until(r.dispatch_id, "waiting_for_developer");
  const m = getDispatch(r.dispatch_id);
  assert.equal(m.waiting_reason, "log in with MFA");
  assert.throws(() => requestHandover(r.dispatch_id, readKeyFromMarks(r.marks), "again"), /already open|wrong session key/);
  assert.throws(() => pauseVerify(r.dispatch_id, "developer"), /waiting for the developer/);
  await sleep(400);
  assert.equal(existsSync(join(r.marks, "post")), false);
  signalHandoverDone(r.dispatch_id, "developer", "logged in");
  await until(r.dispatch_id, "in-flight");
  const done = await settle(r.dispatch_id);
  assert.equal(done.status, "completed", done.error);
  assert.equal(existsSync(join(r.marks, "post")), true);
  assert.ok((done.waited_ms ?? 0) > 0);
  assert.match(done.artifact ?? "", /H1 — log in with MFA — done .* by developer — note: logged in/);
});

function readKeyFromMarks(marks: string): string {
  const env = JSON.parse(readFileSync(join(marks, "env.json"), "utf8"));
  return env.key ?? "wrong-key";
}

test("AC4 timeout: an unanswered handover fails the session and kills the worker", async () => {
  writeCfg({ verify_handover_timeout: 0.02 });
  const r = await begin("handover");
  const done = await settle(r.dispatch_id);
  assert.equal(done.status, "failed");
  assert.match(done.error ?? "", /handover timed out after 0\.02 min waiting for the developer: "log in with MFA"/);
  assert.equal(existsSync(join(r.marks, "post")), false);
  assert.equal(await gone(done.pid!), true);
  writeCfg();
});

test("AC4 paused too long: a paused session past the timeout ends failed", async () => {
  writeCfg({ verify_handover_timeout: 0.02 });
  const r = await begin("pause");
  await untilFile(join(r.marks, "actions.log"));
  pauseVerify(r.dispatch_id, "developer");
  const done = await settle(r.dispatch_id);
  assert.equal(done.status, "failed");
  assert.match(done.error ?? "", /paused too long/);
  writeCfg();
});

test("AC5 clock: handover time does not count against dispatch_timeout_minutes", async () => {
  writeCfg({ verify_handover_timeout: 0.5 }, { dispatch_timeout_minutes: 0.04 });
  const r = await begin("handover");
  await until(r.dispatch_id, "waiting_for_developer");
  await sleep(3000);
  signalHandoverDone(r.dispatch_id, "developer");
  const done = await settle(r.dispatch_id);
  assert.equal(done.status, "completed", done.error);
  assert.doesNotMatch(done.error ?? "", /timed out/);
  const control = await begin("sleep", { SDLC_TEST_SLEEP: "6000" });
  const failed = await settle(control.dispatch_id);
  assert.equal(failed.status, "failed");
  assert.match(failed.error ?? "", /timed out after 0\.04 min/);
  writeCfg();
});

test("AC7 pause: checkpoint blocks while paused and the worker continues after resume", async () => {
  const r = await begin("pause");
  const log = join(r.marks, "actions.log");
  await untilFile(log);
  assert.throws(() => pauseVerify(r.dispatch_id, "agent"), /only the developer/);
  pauseVerify(r.dispatch_id, "developer");
  assert.equal(getDispatch(r.dispatch_id).status, "paused");
  await sleep(500);
  const frozen = readFileSync(log, "utf8").trim().split("\n").length;
  await sleep(700);
  assert.equal(readFileSync(log, "utf8").trim().split("\n").length, frozen, "no action is recorded while paused");
  assert.throws(() => resumeVerify(r.dispatch_id, "ui:alice"), /only the developer/);
  resumeVerify(r.dispatch_id, "developer");
  const done = await settle(r.dispatch_id);
  assert.equal(done.status, "completed", done.error);
  assert.ok(readFileSync(log, "utf8").trim().split("\n").length > frozen);
  assert.ok((done.waited_ms ?? 0) >= 900);
});

test("AC8 scope check: a changed repo file or a new commit fails the session, whatever scope_check says", async () => {
  for (const mode of ["warn", "off"]) {
    writeCfg({ scope_check: mode });
    const written = join(repo, "src", "a.ts");
    const r = await begin("write-repo", { SDLC_TEST_WRITE: written });
    const done = await settle(r.dispatch_id);
    assert.equal(done.status, "failed");
    assert.equal(done.scope_check, "fail");
    assert.ok(done.scope_violation?.some((p) => p.replace(/\\/g, "/").endsWith("src/a.ts")));
    assert.match(done.error ?? "", /src[\\/]a\.ts/);
    execFileSync(process.execPath, ["-e", `require("fs").rmSync(${JSON.stringify(join(repo, "src"))}, { recursive: true, force: true })`]);
  }
  writeCfg();
  const c = await begin("commit", { SDLC_TEST_REPO: repo });
  const done = await settle(c.dispatch_id);
  assert.equal(done.status, "failed");
  assert.match(done.error ?? "", /HEAD/);
});

test("AC9 developer only: other actors, wrong keys and a missing handover are refused", async () => {
  const r = await begin("sleep", { SDLC_TEST_SLEEP: "2500" });
  await untilFile(join(r.marks, "env.json"));
  for (const actor of ["agent", "autonomous:run_1", "ui:alice", ""]) {
    assert.throws(() => signalHandoverDone(r.dispatch_id, actor), /sdlc-orchestrator verify done/);
    assert.throws(() => pauseVerify(r.dispatch_id, actor), /only the developer/);
    assert.throws(() => resumeVerify(r.dispatch_id, actor), /only the developer/);
  }
  assert.throws(() => requestHandover(r.dispatch_id, "not-the-key", "x"), /wrong session key/);
  await assert.rejects(awaitHandover(r.dispatch_id, "not-the-key", 1, 50), /wrong session key/);
  await assert.rejects(checkpoint(r.dispatch_id, "not-the-key", 50), /wrong session key/);
  assert.throws(() => signalHandoverDone(r.dispatch_id, "developer"), /no open handover/);
  assert.equal(readVerifyState(r.dispatch_id)?.handovers.length, 0);
  const done = await settle(r.dispatch_id);
  assert.equal(done.status, "completed", done.error);
});

test("AC13 redaction: secrets never reach the stored record, with redact_secrets on or off", async () => {
  for (const redact of [true, false]) {
    writeCfg({ redact_secrets: redact });
    const s = secret();
    const r = await begin("secret", { SDLC_TEST_SECRET: s });
    await until(r.dispatch_id, "waiting_for_developer");
    const waiting = getDispatch(r.dispatch_id);
    assert.ok(!(waiting.waiting_reason ?? "").includes(s));
    assert.match(waiting.waiting_reason ?? "", /REDACTED/);
    signalHandoverDone(r.dispatch_id, "developer", "used " + s);
    const done = await settle(r.dispatch_id);
    assert.equal(done.status, "completed", done.error);
    assert.match(done.output ?? "", /REDACTED/);
    assert.match(done.artifact ?? "", /REDACTED/);
    assert.match(done.stderr_tail ?? "", /REDACTED/);
    assert.match(done.progress_tail ?? "", /REDACTED/);
    for (const file of [metaFile(r.dispatch_id), verifyFile(r.dispatch_id)]) assert.ok(!readFileSync(file, "utf8").includes(s), file);
  }
  writeCfg({ verify_handover_timeout: 0.02 });
  const s = secret();
  const t = await begin("secret", { SDLC_TEST_SECRET: s });
  const failed = await settle(t.dispatch_id);
  assert.equal(failed.status, "failed");
  assert.match(failed.error ?? "", /REDACTED/);
  assert.ok(!readFileSync(metaFile(t.dispatch_id), "utf8").includes(s));
  writeCfg();
});

test("AC14 no repo files: browser output lands in the data dir, the repo is untouched", async () => {
  const before = listing(repo);
  const r = await begin("playwright");
  const done = await settle(r.dispatch_id);
  assert.equal(done.status, "completed", done.error);
  assert.deepEqual(listing(repo), before);
  assert.equal(existsSync(join(dispatchDir(r.dispatch_id), "work", ".playwright-mcp", "x.png")), true);
  const ev = evidenceDir(r.task_id, r.dispatch_id);
  assert.equal(r.evidence_dir, ev);
  assert.ok(existsSync(join(ev, "ac1.png")));
  assert.ok(ev.startsWith(join(data, "evidence")));
});

test("AC15 autopilot: refused for an autonomous task or when SDLC_AUTOPILOT is set", async () => {
  const before = dispatchIds();
  const marks = marksDir();
  setEnv({ SDLC_TEST_BEHAVIOUR: "ok", SDLC_TEST_MARKS: marks });
  const auto = { verifyContext: () => ({ criteria: ["AC1: x"], requirement_version: 1, autonomous: true }) };
  await assert.rejects(startVerify({ task_id: taskId(), project_root: repo, branch: "story/v1", platform: "w", reader: auto }), /verify is not available in autopilot/);
  process.env.SDLC_AUTOPILOT = "1";
  try {
    await assert.rejects(startVerify({ task_id: taskId(), project_root: repo, branch: "story/v1", platform: "w", reader }), /verify is not available in autopilot/);
  } finally { delete process.env.SDLC_AUTOPILOT; }
  assert.deepEqual(dispatchIds(), before);
  assert.equal(existsSync(join(marks, "started")), false);
});

test("AC18 no credentials: the prompt and env carry no profile content, secrets or key", async () => {
  const profileFile = "planted-" + Math.random().toString(16).slice(2, 8) + ".txt";
  const planted = "planted-secret-" + Math.random().toString(16).slice(2, 10);
  const token = "sk-" + "z".repeat(30);
  const probeEnv = Object.keys(process.env);
  mkdirSync(profileDir(repo), { recursive: true });
  writeFileSync(join(profileDir(repo), profileFile), planted);
  writeCfg({ verify_start_command: `"${process.execPath}" -e "0" --token ${token}` });
  const r = await begin("ok");
  const done = await settle(r.dispatch_id, 30_000).catch((e) => { throw e; });
  assert.ok(["completed", "failed"].includes(done.status));
  const seen = JSON.parse(readFileSync(join(r.marks, "env.json"), "utf8"));
  const prompt = seen.prompt as string;
  assert.ok(prompt.includes("my-api"));
  assert.ok(!prompt.includes(profileDir(repo)));
  assert.ok(!prompt.includes(profileFile));
  assert.ok(!prompt.includes(planted));
  assert.ok(!prompt.includes(token));
  const meta = readDispatchMeta(r.dispatch_id);
  assert.ok(!JSON.stringify(meta).includes(planted));
  const extra = (seen.env as string[]).filter((k) => !probeEnv.includes(k) && !setKeys.has(k) && !k.startsWith("SDLC_VERIFY_"));
  assert.deepEqual(extra, []);
  writeCfg();
});

test("document failures: a missing criterion or an open handover at exit fails the session", async () => {
  const bad = await begin("bad-doc");
  const done = await settle(bad.dispatch_id);
  assert.equal(done.status, "failed");
  assert.match(done.error ?? "", /verification document invalid:.*AC2/);
  const open = await begin("open-exit");
  const failed = await settle(open.dispatch_id);
  assert.equal(failed.status, "failed");
  assert.match(failed.error ?? "", /handover H1 was still open/);
});

test("worker long poll and clearProfile", async () => {
  const r = await begin("sleep", { SDLC_TEST_SLEEP: "2000" });
  await untilFile(join(r.marks, "env.json"));
  assert.throws(() => clearProfile(repo), /is running in this repo/);
  await settle(r.dispatch_id);
  const cleared = clearProfile(repo);
  assert.equal(cleared.path, profileDir(repo));
  assert.equal(existsSync(profileDir(repo)), false);
  assert.equal(clearProfile(repo).cleared, false);
});

const ACS = (...items: string[]) => extractAcceptanceCriteria(["## Acceptance Criteria", ...items.map((t) => `- ${t}`), ""].join("\n"));
const readerOf = (criteria: string[]) => ({ verifyContext: () => ({ criteria, requirement_version: 1, autonomous: false }) });
const promptOf = (marks: string) => JSON.parse(readFileSync(join(marks, "env.json"), "utf8")).prompt as string;

test("F1 criteria keep the requirement's own labels in the prompt and the document check", async () => {
  const r = await begin("ok", { SDLC_TEST_IDS: "1,2,4" }, { reader: readerOf(ACS("AC1: first thing works", "AC2: second thing works", "AC4: fourth thing works")) });
  const done = await settle(r.dispatch_id);
  assert.equal(done.status, "completed", done.error);
  const prompt = promptOf(r.marks);
  assert.match(prompt, /^AC4: fourth thing works$/m);
  assert.match(prompt, /^AC2: second thing works\nAC4: fourth thing works$/m);
  assert.doesNotMatch(prompt, /^AC3: /m);
  assert.doesNotMatch(prompt, /AC\d+: AC\d+/);
  const p = await begin("ok", {}, { reader: readerOf(ACS("first thing works", "second thing works", "third thing works")) });
  const pd = await settle(p.dispatch_id);
  assert.equal(pd.status, "completed", pd.error);
  const pp = promptOf(p.marks);
  assert.match(pp, /^AC1: first thing works$/m);
  assert.match(pp, /^AC3: third thing works$/m);
});

test("F8 criteria and the app url are redacted in the stored record and the result", async () => {
  const s = secret();
  writeCfg({ verify_url: `http://127.0.0.1:${new URL(url).port}/?api_key=${s}&sig=${s}` });
  const r = await begin("ok", {}, { reader: readerOf([`AC1: first works with ${s}`, "AC2: second thing works", "AC3: third thing works"]) });
  const done = await settle(r.dispatch_id);
  assert.equal(done.status, "completed", done.error);
  assert.ok(!readFileSync(metaFile(r.dispatch_id), "utf8").includes(s));
  assert.ok(!JSON.stringify(getDispatch(r.dispatch_id)).includes(s));
  assert.match(done.verify?.criteria[0] ?? "", /REDACTED/);
  writeCfg();
});

async function freePort() {
  const probe = createServer();
  await new Promise<void>((r) => probe.listen(0, "127.0.0.1", r));
  const port = (probe.address() as AddressInfo).port;
  await new Promise((r) => probe.close(r));
  return port;
}

const appScript = join(dir, "app-late.mjs");
writeFileSync(appScript, `
import { createServer } from "node:http";
import { writeFileSync } from "node:fs";
writeFileSync(process.argv[3], JSON.stringify({ pid: process.pid }));
createServer((q, r) => r.end("ok")).listen(Number(process.argv[2]), "127.0.0.1");
if (process.argv[4]) setTimeout(() => writeFileSync(process.argv[4], "late"), 600);
setInterval(() => {}, 1000);
`);

async function withApp(tag: string, lateFile?: string) {
  const port = await freePort();
  const info = join(dir, `app-${tag}.json`);
  const late = lateFile ? ` "${lateFile}"` : "";
  writeCfg({ verify_url: `http://127.0.0.1:${port}`, verify_start_command: `"${process.execPath}" "${appScript}" ${port} "${info}"${late}` });
  return { port, info, pid: () => JSON.parse(readFileSync(info, "utf8")).pid as number };
}

test("F4 start command writes after readiness: compared before the stop, so a repo file it writes fails the session and an ignored one does not", async () => {
  mkdirSync(join(repo, ".git", "info"), { recursive: true });
  writeFileSync(join(repo, ".git", "info", "exclude"), "ignored.log\n");
  const ignored = join(repo, "ignored.log");
  const app = await withApp("ignored", ignored);
  const ok = await begin("sleep", { SDLC_TEST_SLEEP: "1500" }, { readyTimeoutMs: 15_000 });
  const done = await settle(ok.dispatch_id);
  assert.equal(done.status, "completed", done.error);
  assert.equal(await gone(app.pid()), true);
  rmFile(ignored);
  const tracked = join(repo, "late.txt");
  const app2 = await withApp("late", tracked);
  const bad = await begin("sleep", { SDLC_TEST_SLEEP: "1500" }, { readyTimeoutMs: 15_000 });
  const failed = await settle(bad.dispatch_id);
  assert.equal(failed.status, "failed");
  assert.equal(failed.scope_check, "fail");
  assert.ok(failed.scope_violation?.some((p) => p.endsWith("late.txt")));
  assert.equal(await gone(app2.pid()), true);
  rmFile(tracked);
  writeCfg();
});

function rmFile(f: string) {
  execFileSync(process.execPath, ["-e", `require("fs").rmSync(${JSON.stringify(f)}, { force: true })`]);
}

test("F6 cancelDispatch stops the start command", async () => {
  const app = await withApp("cancel");
  const r = await begin("handover", {}, { readyTimeoutMs: 15_000 });
  await until(r.dispatch_id, "waiting_for_developer");
  const pid = app.pid();
  assert.equal(alive(pid), true);
  cancelDispatch(r.dispatch_id);
  assert.equal(await gone(pid), true, "the start command is gone after cancel");
  await settle(r.dispatch_id);
  writeCfg();
});

test("F6 a failed prepare stops the start command", async () => {
  const app = await withApp("prep");
  const port = await freePort();
  writeCfg({ verify_url: `http://127.0.0.1:${port}`, verify_start_command: `"${process.execPath}" "${appScript}" ${app.port} "${app.info}"` });
  await assert.rejects(begin("ok", {}, { readyTimeoutMs: 1500 }), /did not answer/);
  assert.equal(await gone(app.pid()), true);
  writeCfg();
});

test("F6 a deadline enforced on read by another process stops the start command", async () => {
  const app = await withApp("deadline");
  const r = await begin("handover", {}, { readyTimeoutMs: 15_000, intervalMs: 600_000 });
  await until(r.dispatch_id, "waiting_for_developer");
  const pid = app.pid();
  assert.equal(typeof readVerifyState(r.dispatch_id)?.start_pid, "number", "the record names the start command");
  const { updateVerifyState } = await import("../plugins/sdlc/stores/verify-state.js");
  updateVerifyState(r.dispatch_id, (s) => { s.handovers[0].requested_at = new Date(Date.now() - 3 * 3600_000).toISOString(); });
  const script = `const r = await import(${JSON.stringify(new URL("../plugins/sdlc/dispatch/runner.js", import.meta.url).href)}); const m = r.getDispatch(${JSON.stringify(r.dispatch_id)}); console.log(m.status);`;
  const out = execFileSync(process.execPath, ["--input-type=module", "-e", script], { env: { ...process.env, SDLC_DATA_DIR: data }, encoding: "utf8" }).trim();
  assert.equal(out, "failed");
  assert.equal(readVerifyState(r.dispatch_id)?.start_pid, undefined, "the record no longer names the stopped process");
  assert.equal(await gone(pid), true);
  await settle(r.dispatch_id);
  writeCfg();
});

test("F2 handover re-call without a number: a same-reason request just after done returns that handover, a later one opens a new handover", async () => {
  const { pollHandover } = await import("../mcp/dispatch/verify-worker-tools.js");
  const r = await begin("sleep", { SDLC_TEST_SLEEP: "6000" });
  await untilFile(join(r.marks, "env.json"));
  const key = readKeyFromMarks(r.marks);
  const session = { id: r.dispatch_id, key };
  const first = await pollHandover(session, { reason: "log in" }, 150);
  assert.deepEqual(first, { still_waiting: true, handover: 1 });
  signalHandoverDone(r.dispatch_id, "developer");
  const again = await pollHandover(session, { reason: "log in" }, 150);
  assert.equal((again as { state?: string }).state, "done");
  assert.equal(again.handover, 1);
  assert.equal(readVerifyState(r.dispatch_id)?.handovers.length, 1);
  const other = await pollHandover(session, { reason: "enter the code" }, 100);
  assert.deepEqual(other, { still_waiting: true, handover: 2 });
  assert.throws(() => requestHandover(r.dispatch_id, key, "a third thing"), /already open/);
  signalHandoverDone(r.dispatch_id, "developer");
  const { updateVerifyState } = await import("../plugins/sdlc/stores/verify-state.js");
  updateVerifyState(r.dispatch_id, (s) => { s.handovers[1].done_at = new Date(Date.now() - 10 * 60_000).toISOString(); });
  assert.equal(requestHandover(r.dispatch_id, key, "enter the code").handover, 3);
  assert.equal(readVerifyState(r.dispatch_id)?.handovers.length, 3);
  cancelDispatch(r.dispatch_id);
  await settle(r.dispatch_id);
});
