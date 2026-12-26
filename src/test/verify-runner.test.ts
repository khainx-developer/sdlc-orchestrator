import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync, existsSync, realpathSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, spawnSync, execFileSync, type ChildProcess } from "node:child_process";
import { once } from "node:events";

const dir = mkdtempSync(join(tmpdir(), "sdlc-vr-"));
const data = join(dir, "data");
mkdirSync(data);
process.env.SDLC_DATA_DIR = data;

const worker = join(dir, "worker.mjs");
writeFileSync(worker, `
import { readFileSync, writeFileSync } from "node:fs";
const prompt = readFileSync(process.argv[2], "utf8");
const [kind, arg] = (process.env.SDLC_TEST_BEHAVIOUR ?? "echo").split(":");
if (process.env.SDLC_TEST_OUT) writeFileSync(process.env.SDLC_TEST_OUT, JSON.stringify({ cwd: process.cwd(), hook: process.env.SDLC_TEST_HOOK ?? null, prompt }));
if (kind === "secret") {
  console.log(process.env.SDLC_TEST_SECRET);
  console.error(process.env.SDLC_TEST_SECRET);
  await new Promise((r) => setTimeout(r, 300));
}
if (kind === "sleep") { console.log("working"); await new Promise((r) => setTimeout(r, Number(arg))); }
console.log("finished");
`);

const cfgPath = join(dir, "config.json");
const writeCfg = (extra: Record<string, unknown> = {}) =>
  writeFileSync(cfgPath, JSON.stringify({
    default_platform: "w", require_model: false,
    platforms: { w: { command: process.execPath, args: [worker, "{prompt_file}"], prompt_via: "file", mcp_client: true } },
    ...extra,
  }));
writeCfg();
process.env.SDLC_CONFIG = cfgPath;

const repo = join(dir, "my-api");
mkdirSync(repo);
const git = (...a: string[]) => execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...a], { cwd: repo, encoding: "utf8" }).trim();
git("init", "-q", "-b", "main");
writeFileSync(join(repo, "a.txt"), "a");
git("add", "-A");
git("commit", "-q", "-m", "init");

const { startAgentDispatch, getDispatch, cancelDispatch } = await import("../plugins/sdlc/dispatch/runner.js");
const { workClock } = await import("../ai-runtime-adapter/runtime/work-clock.js");
const { prepareCheckout } = await import("../plugins/sdlc/dispatch/checkout.js");
const { accessFor } = await import("../plugins/sdlc/dispatch/session-mode.js");
const { PLATFORMS, resolvePlatform, mcpClientPlatforms } = await import("../ai-runtime-adapter/platforms/platforms.js");
const { verifyPrompt } = await import("../plugins/sdlc/dispatch/prompt.js");
const { dispatchDir, metaFile, isRunning, readDispatchMeta } = await import("../plugins/sdlc/stores/dispatch-store.js");
const { updateVerifyState, readVerifyState, openHandover } = await import("../plugins/sdlc/stores/verify-state.js");

type Hooks = import("../plugins/sdlc/dispatch/runner.js").SessionHooks;
type Meta = import("../plugins/sdlc/stores/dispatch-store.js").DispatchMeta;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const live: ChildProcess[] = [];
after(() => { for (const c of live) c.kill(); });

async function settle(id: string, ms = 20_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const m = getDispatch(id); if (!isRunning(m.status)) return m; await sleep(50); }
  throw new Error("dispatch never finished");
}

async function until(id: string, status: string, ms = 10_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (getDispatch(id).status === status) return; await sleep(50); }
  throw new Error(`dispatch never reached ${status}`);
}

const openHandoverState = (id: string, reason = "log in with MFA", requestedAt = new Date().toISOString()) =>
  updateVerifyState(id, (s) => { s.handovers.push({ n: 1, reason, requested_at: requestedAt, outcome: "open" }); });

function hooks(o: { watch?: boolean; handover?: boolean; log?: { id?: string; finished?: boolean } } = {}): Hooks {
  const work = join(dir, "work-" + Math.random().toString(16).slice(2, 8));
  let timer: NodeJS.Timeout | undefined;
  return {
    cwd: work,
    prompt: (id) => { if (o.log) o.log.id = id; return `VERIFY PROMPT for ${id}`; },
    env: () => ({ SDLC_TEST_HOOK: "from-hook" }),
    async prepare(meta, ctl) {
      if (o.handover) openHandoverState(meta.dispatch_id);
      if (o.watch) timer = setInterval(() => {
        const s = readVerifyState(meta.dispatch_id);
        if (s && openHandover(s)) ctl.clock.pause(); else ctl.clock.resume();
      }, 100);
    },
    async onFinish(meta) {
      if (timer) clearInterval(timer);
      if (o.log) o.log.finished = true;
      meta.artifact = meta.output;
    },
  };
}

const start = (task: string, h: Hooks) => startAgentDispatch({
  kind: "verify", task_id: task, platformId: "w", session: h,
  req: { projectRoot: repo, extraReadRoots: [], prompt: "unused" },
});

const writeMeta = (id: string, over: Partial<Meta>) => {
  mkdirSync(dispatchDir(id), { recursive: true });
  const m = { dispatch_id: id, kind: "verify", task_id: "T-hand", platform: "w", project_root: repo, status: "in-flight", started_at: new Date().toISOString(), ...over };
  writeFileSync(metaFile(id), JSON.stringify(m));
};

function sleeper(): ChildProcess {
  const c = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore", windowsHide: true });
  live.push(c);
  return c;
}

test("work clock: pause stops the countdown, resume continues, expiry fires once, stop cancels", async () => {
  let fired = 0;
  const c = workClock(300, () => fired++);
  await sleep(100);
  c.pause();
  await sleep(500);
  assert.equal(fired, 0, "a paused clock does not count");
  c.resume();
  await sleep(100);
  assert.equal(fired, 0, "only about 100 of 300 ms were used before the pause");
  await sleep(500);
  assert.equal(fired, 1);
  c.resume(); c.pause();
  await sleep(100);
  assert.equal(fired, 1, "expiry fires once");

  let stopped = 0;
  const s = workClock(100, () => stopped++);
  s.stop();
  await sleep(300);
  assert.equal(stopped, 0);
});

test("existing kinds keep the fixed timeout and its message", async () => {
  writeCfg({ dispatch_timeout_minutes: 0.02 });
  process.env.SDLC_TEST_BEHAVIOUR = "sleep:6000";
  const m = await startAgentDispatch({ kind: "analysis", task_id: "T-old", platformId: "w", req: { projectRoot: repo, extraReadRoots: [], prompt: "READ-ONLY" } });
  const done = await settle(m.dispatch_id);
  assert.equal(done.status, "failed");
  assert.match(done.error ?? "", /timed out after 0\.02 min/);
});

test("the seam: the hook's prompt, cwd and env reach the worker, and the meta is a verify record", async () => {
  writeCfg();
  process.env.SDLC_TEST_BEHAVIOUR = "echo";
  process.env.SDLC_TEST_OUT = join(dir, "seam-out.json");
  const log: { id?: string; finished?: boolean } = {};
  const h = hooks({ log });
  const m = await start("T-seam", h);
  assert.equal(m.kind, "verify");
  assert.equal(log.id, m.dispatch_id);
  const done = await settle(m.dispatch_id);
  assert.equal(done.status, "completed");
  assert.equal(log.finished, true);
  const seen = JSON.parse(readFileSync(process.env.SDLC_TEST_OUT, "utf8"));
  assert.equal(realpathSync(seen.cwd), realpathSync(h.cwd));
  assert.equal(seen.hook, "from-hook");
  assert.equal(seen.prompt, `VERIFY PROMPT for ${m.dispatch_id}`);
  assert.equal(done.artifact, done.output);
  delete process.env.SDLC_TEST_OUT;
});

test("a failing prepare saves a failed record with a redacted error and rethrows", async () => {
  const secret = ["pass", "word"].join("") + "=Zx9Qw8Er7Ty6";
  const log: { id?: string } = {};
  const h = hooks({ log });
  h.prepare = async () => { throw new Error(`app not ready ${secret}`); };
  await assert.rejects(start("T-prep", h), /app not ready/);
  const m = readDispatchMeta(log.id!);
  assert.equal(m.status, "failed");
  assert.match(m.error ?? "", /app not ready/);
  assert.doesNotMatch(m.error ?? "", /Zx9Qw8Er7Ty6/);
});

test("AC5 seam: a clock paused during a handover survives a short dispatch timeout", async () => {
  writeCfg({ dispatch_timeout_minutes: 0.03 });
  process.env.SDLC_TEST_BEHAVIOUR = "sleep:3200";
  const m = await start("T-clock", hooks({ watch: true, handover: true }));
  await sleep(2500);
  updateVerifyState(m.dispatch_id, (s) => { s.handovers[0].outcome = "done"; s.handovers[0].done_at = new Date().toISOString(); });
  const done = await settle(m.dispatch_id);
  assert.equal(done.status, "completed", done.error);

  const control = await start("T-clock-control", hooks());
  const failed = await settle(control.dispatch_id);
  assert.equal(failed.status, "failed");
  assert.match(failed.error ?? "", /timed out after 0\.03 min/);
});

test("AC6 process-lost: a waiting session with a live pid stays; the same record with a dead pid is failed", async () => {
  const child = sleeper();
  writeMeta("d_a0000001", { pid: child.pid });
  openHandoverState("d_a0000001");
  const waiting = getDispatch("d_a0000001");
  assert.equal(waiting.status, "waiting_for_developer");
  assert.equal(waiting.waiting_reason, "log in with MFA");
  assert.ok(waiting.waiting_since);
  assert.equal(readDispatchMeta("d_a0000001").status, "in-flight");
  const gone = once(child, "exit");
  child.kill();
  await gone;
  assert.equal(getDispatch("d_a0000001").status, "failed");

  const dead = spawnSync(process.execPath, ["-e", ""]).pid;
  writeMeta("d_a0000002", { pid: dead });
  openHandoverState("d_a0000002");
  const lost = getDispatch("d_a0000002");
  assert.equal(lost.status, "failed");
  assert.match(lost.error ?? "", /process lost/);
});

test("process-lost: an in-flight record with no pid is failed once it is older than the timeout, and kept while fresh", () => {
  writeMeta("d_a0000010", {});
  assert.equal(getDispatch("d_a0000010").status, "in-flight");
  writeMeta("d_a0000010", { status: "completed" });
  const old = new Date(Date.now() - 24 * 60 * 60_000).toISOString();
  writeMeta("d_a0000011", { started_at: old });
  const lost = getDispatch("d_a0000011");
  assert.equal(lost.status, "failed");
  assert.match(lost.error ?? "", /never started a process/);
  assert.equal(readDispatchMeta("d_a0000011").status, "failed");
});

test("AC6 cancel: cancelling a waiting session ends it failed and kills the worker", async () => {
  process.env.SDLC_TEST_BEHAVIOUR = "sleep:30000";
  writeCfg();
  const m = await start("T-cancel", hooks({ handover: true }));
  await until(m.dispatch_id, "waiting_for_developer");
  cancelDispatch(m.dispatch_id);
  const done = await settle(m.dispatch_id);
  assert.equal(done.status, "failed");
  assert.match(done.error ?? "", /cancelled by user/);
  assert.throws(() => process.kill(m.pid!, 0));
});

test("AC6 checkout: a waiting verify session blocks another task's checkout; a finished one does not", async () => {
  const child = sleeper();
  writeMeta("d_a0000003", { pid: child.pid, task_id: "T-wait" });
  openHandoverState("d_a0000003");
  await assert.rejects(prepareCheckout(repo, "story/other", "T-other"), /T-wait already has a verify session running/);
  writeMeta("d_a0000003", { pid: child.pid, task_id: "T-wait", status: "completed" });
  await prepareCheckout(repo, "story/other", "T-other");
  git("checkout", "-q", "main");
});

test("read-time deadline: an expired handover is enforced on read, as after a server restart", async () => {
  const child = sleeper();
  const exited = once(child, "exit");
  writeMeta("d_a0000004", {
    pid: child.pid,
    verify: { url: "https://app.example.test", headed: true, criteria: ["c"], requirement_version: 1, evidence_dir: join(dir, "ev"), profile_label: "my-api", handover_count: 1, handover_timeout_minutes: 0.001 },
  });
  openHandoverState("d_a0000004", "log in with MFA", new Date(Date.now() - 60_000).toISOString());
  const m = getDispatch("d_a0000004");
  assert.equal(m.status, "failed");
  assert.match(m.error ?? "", /handover timed out after 0\.001 min waiting for the developer: "log in with MFA"/);
  await Promise.race([exited, sleep(5000).then(() => assert.fail("the worker was not killed"))]);
  assert.equal(readDispatchMeta("d_a0000004").status, "failed");
});

test("verify output is redacted in every stored text field even with redact_secrets off", async () => {
  writeCfg({ redact_secrets: false });
  const secret = ["pass", "word"].join("") + "=Zx9Qw8Er7Ty6";
  process.env.SDLC_TEST_SECRET = secret;
  process.env.SDLC_TEST_BEHAVIOUR = "secret";
  const h = hooks();
  h.onFinish = async (meta) => { meta.artifact = `doc ${secret}`; meta.error = `bad ${secret}`; };
  const m = await start("T-redact", h);
  const done = await settle(m.dispatch_id);
  const raw = readFileSync(metaFile(m.dispatch_id), "utf8");
  assert.doesNotMatch(raw, /Zx9Qw8Er7Ty6/);
  for (const f of ["output", "artifact", "stderr_tail", "error"] as const) assert.match(done[f] ?? "", /REDACTED/, f);
  assert.match(done.progress_tail ?? "", /REDACTED/);
  delete process.env.SDLC_TEST_SECRET;
});

test("platforms: verify mode is restricted on claude and copilot; mcp_client is for claude and copilot unless a config entry declares it", () => {
  const base = { prompt: "P", promptFile: join(dir, "p.md"), projectRoot: repo, extraReadRoots: [join(dir, "wt")] };
  const args = PLATFORMS.claude.build({ ...base, ...accessFor("verify") }, {}, "P").args.join(" ");
  assert.match(args, /--allowedTools Read,Grep,Glob,mcp__playwright,mcp__dispatch__verify_request_handover,mcp__dispatch__verify_checkpoint/);
  assert.match(args, /--disallowedTools Edit,Write,MultiEdit,NotebookEdit,Bash,mcp__workflow-state/);
  assert.match(args, /--add-dir .*wt/);
  assert.doesNotMatch(args, /acceptEdits/);
  const mcp = { servers: { playwright: { command: "npx", args: ["-y", "@playwright/mcp@latest", "--user-data-dir", join(dir, "profile"), "--headless"] } }, allow: [{ server: "playwright" }, { server: "dispatch", tool: "verify_checkpoint" }], deny: [{ server: "workflow-state" }] };
  const cl = PLATFORMS.claude.build({ ...base, ...accessFor("verify"), mcp }, {}, "P");
  const clFile = cl.files!.find((f) => cl.args[cl.args.indexOf("--mcp-config") + 1] === f.path)!;
  assert.ok(JSON.parse(clFile.content).mcpServers.playwright.args.includes(join(dir, "profile")));
  assert.match(cl.args.join(" "), /--disallowedTools Edit,Write,MultiEdit,NotebookEdit,Bash,mcp__workflow-state/);
  const cop = PLATFORMS.copilot.build({ ...base, ...accessFor("verify"), mcp }, {}, "P");
  const copArgs = cop.args.join(" ");
  assert.match(copArgs, /--deny-tool shell/);
  assert.match(copArgs, /--deny-tool write/);
  assert.match(copArgs, /--deny-tool workflow-state/);
  assert.match(copArgs, /--allow-tool playwright --allow-tool dispatch\(verify_checkpoint\)/);
  assert.doesNotMatch(copArgs, /--allow-all-tools/);
  const cfgFile = cop.files![0];
  assert.ok(cop.args.includes(`@${cfgFile.path}`));
  const server = JSON.parse(cfgFile.content).mcpServers.playwright;
  assert.ok(server.args.includes("@playwright/mcp@latest") && server.args.includes(join(dir, "profile")) && server.args.includes("--headless"));
  assert.doesNotMatch(PLATFORMS.copilot.build({ ...base, ...accessFor("analysis") }, {}, "P").args.join(" "), /playwright|additional-mcp-config/);
  assert.equal(PLATFORMS.claude.mcp_client, true);
  assert.equal(PLATFORMS.copilot.mcp_client, true);
  assert.equal(PLATFORMS.cursor.mcp_client, undefined);
  assert.equal(resolvePlatform("mine", { mine: { command: "x", mcp_client: true } }).platform.mcp_client, true);
  assert.equal(resolvePlatform("mine", { mine: { command: "x" } }).platform.mcp_client, undefined);
  assert.deepEqual(mcpClientPlatforms({ mine: { command: "x", mcp_client: true }, copilot: { mcp_client: true }, other: { command: "y" } }).sort(), ["claude", "copilot", "mine"]);
});

test("verifyPrompt carries the criteria, url, evidence folder and profile label, and no key or path to the profile", () => {
  const p = verifyPrompt({ projectRoot: repo, branch: "story/x", url: "https://app.example.test", headed: false, criteria: ["AC1: first", "AC2: second"], evidenceDir: join(dir, "ev"), profileLabel: "my-api" });
  assert.match(p, /AC1: first/);
  assert.match(p, /AC2: second/);
  assert.match(p, /https:\/\/app\.example\.test/);
  assert.match(p, /headless/);
  assert.match(p, /Browser profile: my-api/);
  assert.match(p, /verify_request_handover/);
  assert.match(p, /verify_checkpoint/);
  assert.match(p, /never fix them/);
  assert.match(p, /UNTRUSTED CONTENT/);
  assert.equal(existsSync(join(data, "dispatches")), true);
  assert.ok(readdirSync(join(data, "dispatches")).length > 0);
});
