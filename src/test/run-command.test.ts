import { test } from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { runCommand } from "../ai-factory-core/execution/run-command.js";
import { LocalRuntime } from "../ai-runtime-adapter/runtime/local.js";
import type { ProcessHandlers, ProcessSpec, Runtime } from "../ai-runtime-adapter/runtime/runtime.js";

class FakeRuntime implements Runtime {
  specs: ProcessSpec[] = [];
  killed: (number | undefined)[] = [];
  private handlers?: ProcessHandlers;
  constructor(private script: (h: ProcessHandlers) => void) {}
  start(spec: ProcessSpec, h: ProcessHandlers) { this.specs.push(spec); this.handlers = h; setImmediate(() => this.script(h)); return { pid: 77 }; }
  kill(pid?: number) { this.killed.push(pid); this.handlers?.onExit(null); }
  check() { return "alive" as const; }
  async startedAt() { return null; }
}

test("a command runs through the runtime in a shell, with stdout and stderr in arrival order", async () => {
  const rt = new FakeRuntime((h) => { h.onStdout("one "); h.onStderr("two "); h.onStdout("three"); h.onExit(4); });
  const run = runCommand(rt, { command: "echo hi", cwd: "/w" });
  assert.equal(run.pid, 77);
  const r = await run.done;
  assert.deepEqual(r, { code: 4, error: undefined, output: "one two three", timedOut: false });
  assert.deepEqual({ command: rt.specs[0].command, shell: rt.specs[0].shell, cwd: rt.specs[0].cwd }, { command: "echo hi", shell: true, cwd: "/w" });
});

test("a command past its time limit is killed through the runtime and reported as timed out", async () => {
  const rt = new FakeRuntime(() => undefined);
  const r = await runCommand(rt, { command: "sleep", cwd: "/w", timeoutMs: 30 }).done;
  assert.equal(r.timedOut, true);
  assert.deepEqual(rt.killed, [77]);
});

test("a command that cannot start reports the error", async () => {
  const r = await runCommand(new FakeRuntime((h) => h.onExit(null, new Error("spawn failed"))), { command: "x", cwd: "/w" }).done;
  assert.equal(r.error, "spawn failed");
  assert.equal(r.code, null);
});

test("the local runtime runs a real shell command and keeps only the output tail", async () => {
  const r = await runCommand(new LocalRuntime(), { command: `"${process.execPath}" -e "process.stdout.write('x'.repeat(100));process.exit(3)"`, cwd: tmpdir(), maxCapture: 10 }).done;
  assert.equal(r.code, 3);
  assert.equal(r.output, "x".repeat(10));
});
