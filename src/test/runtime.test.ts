import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { execute } from "../ai-factory-core/execution/execute.js";
import { LocalRuntime } from "../ai-runtime-adapter/runtime/local.js";
import type { ProcessHandlers, ProcessSpec, Runtime } from "../ai-runtime-adapter/runtime/runtime.js";

const dir = mkdtempSync(join(tmpdir(), "sdlc-rt-"));
process.env.SDLC_DATA_DIR = dir;
const cfgPath = join(dir, "config.json");
const writeCfg = (extra: object = {}) => writeFileSync(cfgPath, JSON.stringify({ default_platform: "claude", require_model: false, platforms: {}, ...extra }));
process.env.SDLC_CONFIG = cfgPath;
writeCfg();
const repo = join(dir, "repo");
mkdirSync(repo);
execFileSync("git", ["init", "-q"], { cwd: repo });
execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init"], { cwd: repo });
const { startAgentDispatch, getDispatch } = await import("../plugins/sdlc/dispatch/runner.js");

interface Script { stdout?: string; stderr?: string; code?: number | null; error?: Error; hang?: boolean; touch?: string }

class FakeRuntime implements Runtime {
  specs: ProcessSpec[] = [];
  killed: (number | undefined)[] = [];
  private exits = new Map<number, ProcessHandlers>();
  constructor(private script: Script) {}
  start(spec: ProcessSpec, h: ProcessHandlers) {
    this.specs.push(spec);
    const pid = 4_000_000 + this.specs.length;
    if (this.script.touch) writeFileSync(join(spec.cwd, this.script.touch), "changed");
    setImmediate(() => {
      if (this.script.stdout) h.onStdout(this.script.stdout);
      if (this.script.stderr) h.onStderr(this.script.stderr);
      if (this.script.hang) this.exits.set(pid, h);
      else h.onExit(this.script.code ?? 0, this.script.error);
    });
    return { pid };
  }
  kill(pid?: number) { this.killed.push(pid); if (pid) this.exits.get(pid)?.onExit(null); }
  check() { return "alive" as const; }
  async startedAt() { return null; }
}

const go = (rt: Runtime, extra: object = {}) => startAgentDispatch({
  kind: "analysis", task_id: "T-rt", platformId: "claude", runtime: rt, req: { projectRoot: repo, extraReadRoots: [], prompt: "hello", model: "m" }, ...extra,
});
async function wait(id: string) {
  for (let i = 0; i < 100; i++) { const m = getDispatch(id); if (m.status !== "in-flight") return m; await new Promise((r) => setTimeout(r, 50)); }
  throw new Error("dispatch never finished");
}

test("execute captures output, counts bytes and settles once", async () => {
  const rt = new FakeRuntime({ stdout: "out", stderr: "err", code: 3 });
  const seen: number[] = [];
  const run = execute(rt, { command: "x", args: [], cwd: repo, shell: false }, { maxCapture: 4, onData: (s) => seen.push(s.bytes) });
  const o = await run.done;
  assert.deepEqual({ code: o.code, stdout: o.stdout, stderr: o.stderr, bytes: o.bytes }, { code: 3, stdout: "out", stderr: "err", bytes: 6 });
  assert.deepEqual(seen, [3, 6]);
  const small = await execute(new FakeRuntime({ stdout: "abcdefgh" }), { command: "x", args: [], cwd: repo, shell: false }, { maxCapture: 4 }).done;
  assert.equal(small.stdout, "efgh");
});

test("the local runtime runs a real process and reports its exit", async () => {
  const o = await execute(new LocalRuntime(), { command: process.execPath, args: ["-e", "process.stdout.write(require('fs').readFileSync(0,'utf8')+'!');process.exit(2)"], cwd: repo, shell: false, stdin: "in" }, { maxCapture: 100 }).done;
  assert.deepEqual({ code: o.code, stdout: o.stdout }, { code: 2, stdout: "in!" });
  const missing = await execute(new LocalRuntime(), { command: "no-such-binary-xyz", args: [], cwd: repo, shell: false }, { maxCapture: 100 }).done;
  assert.ok(missing.spawnError || missing.code !== 0);
});

test("the claude adapter runs through a fake runtime: read-only flags are passed, the output is parsed and the record completes", async () => {
  const rt = new FakeRuntime({ stdout: JSON.stringify({ result: "<<<ARTIFACT\n# Requirement: x\nARTIFACT>>>", usage: { input_tokens: 5, output_tokens: 7 } }) });
  const m = await wait((await go(rt)).dispatch_id);
  assert.equal(m.status, "completed");
  assert.equal(rt.specs.length, 1);
  assert.match(rt.specs[0].args.join(" "), /--disallowedTools Edit,Write,MultiEdit,NotebookEdit,Bash/);
  assert.equal(rt.specs[0].stdin, "hello");
  assert.equal(m.usage?.source, "reported");
  assert.equal(m.output_bytes! > 0, true);
});

test("a read-only session that changed a file is failed with read_only_violation, as before", async () => {
  const rt = new FakeRuntime({ stdout: "{}", touch: "stray.txt" });
  const m = await wait((await go(rt)).dispatch_id);
  assert.equal(m.status, "failed");
  assert.deepEqual(m.read_only_violation, ["stray.txt"]);
});

test("a session past the time limit is killed through the runtime and fails with a timeout error", async () => {
  writeCfg({ dispatch_timeout_minutes: 0.01 });
  const rt = new FakeRuntime({ hang: true });
  const m = await wait((await go(rt)).dispatch_id);
  writeCfg();
  assert.equal(m.status, "failed");
  assert.match(m.error ?? "", /timed out after/);
  assert.equal(rt.killed.length, 1);
});

test("a session that could not start fails with the start error and a non-zero result", async () => {
  const rt = new FakeRuntime({ code: null, error: new Error("boom") });
  const m = await wait((await go(rt)).dispatch_id);
  assert.equal(m.status, "failed");
  assert.match(m.error ?? "", /could not start '.*claude.*': boom/);
});
