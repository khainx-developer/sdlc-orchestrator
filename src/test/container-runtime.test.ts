import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, symlinkSync, realpathSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join, dirname, parse } from "node:path";
import { execFileSync } from "node:child_process";
import { execute } from "../ai-factory-core/execution/execute.js";
import { ContainerRuntime, containerOptions, containerPathOf, rewriteHostPaths, type ContainerOptions } from "../ai-runtime-adapter/runtime/container.js";
import { selectRuntime } from "../ai-runtime-adapter/runtime/select.js";
import { localRuntime } from "../ai-runtime-adapter/runtime/local.js";
import { PLATFORMS } from "../ai-runtime-adapter/platforms/platforms.js";
import type { ProcessSpec } from "../ai-runtime-adapter/runtime/runtime.js";

const dir = realpathSync(mkdtempSync(join(tmpdir(), "sdlc-ct-")));
process.env.SDLC_DATA_DIR = dir;
const cfgPath = join(dir, "config.json");
const writeCfg = (extra: object = {}) => writeFileSync(cfgPath, JSON.stringify({ default_platform: "claude", require_model: false, platforms: {}, ...extra }));
process.env.SDLC_CONFIG = cfgPath;
writeCfg();
const log = join(dir, "engine.log");
process.env.FAKE_ENGINE_LOG = log;
const repo = join(dir, "repo");
const notes = join(dir, "notes");
const outside = join(dir, "outside");
for (const d of [repo, notes, outside]) mkdirSync(d);
execFileSync("git", ["init", "-q"], { cwd: repo });
execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init"], { cwd: repo });

const engine = join(dir, "fake-engine.mjs");
writeFileSync(engine, `
import { appendFileSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { spawn } from "node:child_process";
const args = process.argv.slice(2);
const log = process.env.FAKE_ENGINE_LOG;
const note = (o) => appendFileSync(log, JSON.stringify(o) + "\\n");
if (args[0] === "kill") {
  note({ kill: args[1] });
  const f = log + "." + args[1];
  if (existsSync(f)) { try { process.kill(Number(readFileSync(f, "utf8")), "SIGKILL"); } catch {} }
  process.exit(0);
}
const run = { name: "", workdir: "", mounts: [], env: [], network: null, memory: null, cpus: null, user: null, image: "", command: "", args: [] };
let i = 1;
for (; i < args.length; i++) {
  const a = args[i];
  if (a === "--name") run.name = args[++i];
  else if (a === "-w") run.workdir = args[++i];
  else if (a === "--mount") run.mounts.push(args[++i]);
  else if (a === "-e") run.env.push(args[++i]);
  else if (a === "--network") run.network = args[++i];
  else if (a === "--memory") run.memory = args[++i];
  else if (a === "--cpus") run.cpus = args[++i];
  else if (a === "--user") run.user = args[++i];
  else if (a.startsWith("-")) continue;
  else break;
}
run.image = args[i]; run.command = args[i + 1]; run.args = args.slice(i + 2);
note({ run });
if (!process.env.FAKE_ENGINE_EXEC) {
  process.stdout.write(process.env.FAKE_ENGINE_STDOUT ?? "");
  process.exit(Number(process.env.FAKE_ENGINE_CODE ?? 0));
}
const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot };
for (const n of run.env) if (process.env[n] !== undefined) env[n] = process.env[n];
const child = spawn(run.command, run.args, { cwd: run.workdir, env, stdio: ["pipe", "inherit", "inherit"] });
writeFileSync(log + "." + run.name, String(child.pid));
process.stdin.pipe(child.stdin);
child.on("error", () => process.exit(127));
child.on("close", (c) => process.exit(c ?? 137));
`);

const opts = (extra: Partial<ContainerOptions> = {}): ContainerOptions => ({ engine: process.execPath, engineArgs: [engine], image: "worker-image", env: [], hostPlatform: "linux", ...extra });
const runs = () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const resetLog = () => writeFileSync(log, "");
const spec = (extra: Partial<ProcessSpec> = {}): ProcessSpec => ({ command: "worker", args: ["--flag", "x"], cwd: repo, shell: false, workspace: { root: repo, readRoots: [], writable: false }, ...extra });
const go = (rt: ContainerRuntime, s: ProcessSpec) => execute(rt, s, { maxCapture: 10_000 }).done;

test("a run reaches the engine with the workspace mounted, the command unchanged, and the output comes back", async () => {
  resetLog();
  process.env.FAKE_ENGINE_STDOUT = "hello from the container";
  process.env.FAKE_ENGINE_CODE = "3";
  const o = await go(new ContainerRuntime(opts()), spec({ workspace: { root: repo, readRoots: [notes], writable: true } }));
  delete process.env.FAKE_ENGINE_STDOUT;
  delete process.env.FAKE_ENGINE_CODE;
  assert.deepEqual({ code: o.code, stdout: o.stdout }, { code: 3, stdout: "hello from the container" });
  const r = runs()[0].run;
  assert.equal(r.image, "worker-image");
  assert.equal(r.command, "worker");
  assert.deepEqual(r.args, ["--flag", "x"]);
  assert.equal(r.workdir, repo);
  assert.deepEqual(r.mounts.sort(), [`type=bind,src=${notes},dst=${notes},readonly`, `type=bind,src=${repo},dst=${repo}`].sort());
});

test("a read-only workspace is mounted read-only, and the runtime reports what it enforced", async () => {
  resetLog();
  const rt = new ContainerRuntime(opts({ network: "restricted-net", memoryMb: 512, cpus: 1.5 }));
  let enforcement: string[] | undefined;
  const orig = rt.start.bind(rt);
  rt.start = (s, h) => { const p = orig(s, h); enforcement = p.enforcement; return p; };
  await go(rt, spec({ workspace: { root: repo, readRoots: [], writable: false } }));
  const r = runs()[0].run;
  assert.deepEqual(r.mounts, [`type=bind,src=${repo},dst=${repo},readonly`]);
  assert.equal(r.network, "restricted-net");
  assert.equal(r.memory, "512m");
  assert.equal(r.cpus, "1.5");
  assert.ok(enforcement?.some((e) => /workspace mounted read-only/.test(e)));
  assert.ok(enforcement?.some((e) => /network restricted-net/.test(e)));
});

test("only the named environment variables reach the container, and their values stay off the command line", async () => {
  resetLog();
  process.env.WORKER_API_KEY = "key-value-123";
  process.env.OTHER_SECRET = "must-not-pass";
  await go(new ContainerRuntime(opts({ env: ["WORKER_API_KEY", "NOT_SET_ANYWHERE"] })), spec());
  const r = runs()[0].run;
  assert.deepEqual(r.env.filter((n: string) => !n.startsWith("HOME=")), ["WORKER_API_KEY"]);
  assert.equal(JSON.stringify(runs()).includes("key-value-123"), false);
  assert.equal(JSON.stringify(runs()).includes("must-not-pass"), false);
  delete process.env.WORKER_API_KEY;
  delete process.env.OTHER_SECRET;
});

test("stdin and a real command run through the engine, and the environment is limited to the allow-list", async () => {
  resetLog();
  process.env.FAKE_ENGINE_EXEC = "1";
  process.env.WORKER_API_KEY = "k1";
  process.env.OTHER_SECRET = "s1";
  const script = "process.stdout.write(require('fs').readFileSync(0,'utf8')+'|'+(process.env.WORKER_API_KEY||'')+'|'+(process.env.OTHER_SECRET||'')+'|'+process.cwd())";
  const o = await go(new ContainerRuntime(opts({ env: ["WORKER_API_KEY"] })), spec({ command: process.execPath, args: ["-e", script], stdin: "prompt" }));
  delete process.env.FAKE_ENGINE_EXEC;
  delete process.env.WORKER_API_KEY;
  delete process.env.OTHER_SECRET;
  assert.equal(o.stdout, `prompt|k1||${repo}`);
});

test("kill stops the container through the engine and the run settles", async () => {
  resetLog();
  process.env.FAKE_ENGINE_EXEC = "1";
  const rt = new ContainerRuntime(opts());
  const run = execute(rt, spec({ command: process.execPath, args: ["-e", "setInterval(()=>{},1000)"] }), { maxCapture: 1000 });
  for (let i = 0; i < 100 && !existsSync(log) ; i++) await new Promise((r) => setTimeout(r, 50));
  for (let i = 0; i < 100 && !readFileSync(log, "utf8").includes('"run"'); i++) await new Promise((r) => setTimeout(r, 50));
  await new Promise((r) => setTimeout(r, 300));
  rt.kill(run.pid);
  const o = await run.done;
  delete process.env.FAKE_ENGINE_EXEC;
  const name = runs().find((x) => x.run)!.run.name;
  assert.ok(runs().some((x) => x.kill === name));
  assert.notEqual(o.code, 0);
});

test("a missing engine refuses before anything starts", async () => {
  resetLog();
  const o = await go(new ContainerRuntime(opts({ engine: "no-such-engine-xyz", engineArgs: [] })), spec());
  assert.match(o.spawnError?.message ?? "", /container engine 'no-such-engine-xyz' not found/);
  assert.deepEqual(runs(), []);
});

test("Windows paths map to /mnt/<drive>/... and are rewritten in arguments and text, whole path segments only", () => {
  assert.equal(containerPathOf("C:\\Users\\a b\\repo", "win32"), "/mnt/c/Users/a b/repo");
  assert.equal(containerPathOf("/home/a/repo", "linux"), "/home/a/repo");
  const maps = [
    { host: "C:\\Users\\a\\repo", container: "/mnt/c/Users/a/repo" },
    { host: "C:\\data\\d1", container: "/mnt/c/data/d1" },
  ];
  const r = (t: string) => rewriteHostPaths(t, maps, "win32");
  assert.equal(r("C:\\Users\\a\\repo"), "/mnt/c/Users/a/repo");
  assert.equal(r("--settings=C:\\data\\d1\\restrictions.settings.json"), "--settings=/mnt/c/data/d1/restrictions.settings.json");
  assert.equal(r("Read the file C:\\data\\d1\\prompt.md and follow it."), "Read the file /mnt/c/data/d1/prompt.md and follow it.");
  assert.equal(r("c:/users/A/REPO/src/x.ts, and (C:\\Users\\a\\repo)"), "/mnt/c/Users/a/repo/src/x.ts, and (/mnt/c/Users/a/repo)");
  assert.equal(r('{"p":"C:\\\\data\\\\d1\\\\prompt.md"}'), '{"p":"/mnt/c/data/d1/prompt.md"}');
  assert.equal(r("C:\\Users\\a\\repo2\\x"), "C:\\Users\\a\\repo2\\x");
  assert.equal(rewriteHostPaths("/home/a/repo/x", [{ host: "/home/a/repo", container: "/home/a/repo" }], "linux"), "/home/a/repo/x");
});

test("on a Windows host the folders are mounted under /mnt and the worker's arguments and prompt use those paths", { skip: process.platform !== "win32" }, async () => {
  resetLog();
  const real = new ContainerRuntime({ ...opts(), hostPlatform: undefined });
  await go(real, spec({ command: "claude", args: ["--add-dir", notes, "--settings", join(notes, "s.json")], stdin: `read ${join(notes, "prompt.md")} in ${repo}`, workspace: { root: repo, readRoots: [notes], writable: false } }));
  const r = runs()[0].run;
  const c = (p: string) => containerPathOf(p, "win32");
  assert.deepEqual(r.mounts.sort(), [`type=bind,src=${notes},dst=${c(notes)},readonly`, `type=bind,src=${repo},dst=${c(repo)},readonly`].sort());
  assert.equal(r.workdir, c(repo));
  assert.deepEqual(r.args, ["--add-dir", c(notes), "--settings", c(notes) + "/s.json"]);
  assert.equal(r.command, "claude");
  assert.equal(r.user, null);
});

const refused = async (s: ProcessSpec, pattern: RegExp) => {
  resetLog();
  const o = await go(new ContainerRuntime(opts()), s);
  assert.match(o.spawnError?.message ?? "", pattern);
  assert.deepEqual(runs(), []);
};

test("a run without a workspace is refused", async () => {
  await refused({ command: "w", args: [], cwd: repo, shell: false }, /needs a workspace/);
});

test("a working folder outside the workspace is refused", async () => {
  await refused(spec({ cwd: outside }), /outside the workspace/);
});

test("a working folder that leaves the workspace through a link is refused", async () => {
  const link = join(repo, "escape");
  symlinkSync(outside, link, process.platform === "win32" ? "junction" : "dir");
  await refused(spec({ cwd: link }), /outside the workspace/);
});

test("a folder that does not exist, a relative folder and a name with a comma are refused", async () => {
  await refused(spec({ workspace: { root: repo, readRoots: [join(dir, "missing")], writable: false } }), /does not exist/);
  await refused(spec({ workspace: { root: repo, readRoots: ["relative/dir"], writable: false } }), /absolute/);
  const comma = join(dir, "a,b");
  mkdirSync(comma);
  await refused(spec({ cwd: comma, workspace: { root: comma, readRoots: [], writable: false } }), /comma/);
});

test("a mount that is the filesystem root or holds the home folder is refused", async () => {
  await refused(spec({ cwd: parse(repo).root, workspace: { root: parse(repo).root, readRoots: [], writable: true } }), /holds the home folder/);
  await refused(spec({ cwd: homedir(), workspace: { root: homedir(), readRoots: [], writable: true } }), /holds the home folder/);
  await refused(spec({ workspace: { root: repo, readRoots: [dirname(homedir())], writable: false } }), /holds the home folder/);
});

test("the container options need an image, a plain engine name and valid variable names", () => {
  assert.throws(() => containerOptions({}), /container\.image/);
  assert.throws(() => containerOptions({ image: "i", env: ["BAD NAME"] }), /variable name/);
  const o = containerOptions({ image: "i", memory_mb: 256 });
  assert.deepEqual({ engine: o.engine, image: o.image, memoryMb: o.memoryMb, env: o.env }, { engine: "docker", image: "i", memoryMb: 256, env: [] });
});

test("the runtime is chosen by the platform setting and defaults to local", () => {
  assert.equal(selectRuntime(undefined, undefined), localRuntime);
  assert.equal(selectRuntime("local", { image: "i" }), localRuntime);
  assert.ok(selectRuntime("container", { image: "i" }) instanceof ContainerRuntime);
  assert.throws(() => selectRuntime("container", undefined), /container\.image/);
});

test("every built-in adapter runs through the container runtime with its command and arguments unchanged", async () => {
  const promptFile = join(notes, "prompt.md");
  for (const id of ["claude", "copilot", "cursor", "generic"]) {
    for (const permission of ["read-only", "read-write"] as const) {
      resetLog();
      const inv = PLATFORMS[id].build({ permission, prompt: "do it", promptFile, projectRoot: repo, extraReadRoots: [notes] }, id === "generic" ? { command: "my-cli", args: ["--go"] } : {}, "do it");
      await go(new ContainerRuntime(opts()), { command: inv.command, args: inv.args, cwd: repo, shell: false, stdin: inv.stdin, workspace: { root: repo, readRoots: [notes], writable: permission === "read-write" } });
      const r = runs()[0].run;
      assert.equal(r.command, inv.command, id);
      assert.deepEqual(r.args, inv.args, id);
    }
  }
});

test("a dispatch on the claude adapter runs through a container runtime and gets the workspace from the plugin", async () => {
  const { startAgentDispatch, getDispatch } = await import("../plugins/sdlc/dispatch/runner.js");
  resetLog();
  process.env.FAKE_ENGINE_STDOUT = JSON.stringify({ result: "<<<ARTIFACT\n# Requirement: x\nARTIFACT>>>", usage: { input_tokens: 5, output_tokens: 7 } });
  const started = await startAgentDispatch({
    kind: "analysis", task_id: "T-ct", platformId: "claude", runtime: new ContainerRuntime(opts()),
    req: { projectRoot: repo, extraReadRoots: [notes], prompt: "hello", model: "m" },
  });
  let m = getDispatch(started.dispatch_id);
  for (let i = 0; i < 100 && m.status === "in-flight"; i++) { await new Promise((r) => setTimeout(r, 50)); m = getDispatch(started.dispatch_id); }
  delete process.env.FAKE_ENGINE_STDOUT;
  assert.equal(m.status, "completed");
  const r = runs()[0].run;
  assert.equal(r.command, "claude");
  assert.match(r.args.join(" "), /--disallowedTools Edit,Write,MultiEdit,NotebookEdit,Bash/);
  assert.ok(r.mounts.includes(`type=bind,src=${repo},dst=${repo},readonly`));
  assert.ok(r.mounts.includes(`type=bind,src=${notes},dst=${notes},readonly`));
  assert.ok(r.mounts.some((x: string) => x.includes("dispatches") && x.endsWith(",readonly")));
  assert.ok(m.runtime_enforcement?.some((e: string) => /workspace mounted read-only/.test(e)));
});
