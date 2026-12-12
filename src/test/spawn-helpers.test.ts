import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runShellSync, runProcess, startBackground } from "../ai-runtime-adapter/runtime/spawn.js";

const dir = mkdtempSync(join(tmpdir(), "sdlc-spawn-"));
const script = (name: string, body: string) => { const p = join(dir, name); writeFileSync(p, body); return p; };
const node = JSON.stringify(process.execPath);

test("runShellSync runs a shell command, feeds stdin and returns the exit code and output", () => {
  const p = script("echo.mjs", `process.stdin.on("data", (d) => { process.stdout.write("in:" + d); process.stderr.write("err"); process.exit(3); });`);
  const r = runShellSync(`${node} ${JSON.stringify(p)}`, { cwd: dir, env: process.env, input: "hi", timeoutMs: 20_000 });
  assert.equal(r.code, 3);
  assert.equal(r.output, "in:hierr");
  assert.equal(r.error, undefined);
  assert.equal(r.timedOut, false);
});

test("runShellSync reports a timeout", () => {
  const p = script("slow.mjs", `setTimeout(() => {}, 30000);`);
  const r = runShellSync(`${node} ${JSON.stringify(p)}`, { cwd: dir, env: process.env, timeoutMs: 300 });
  assert.equal(r.timedOut, true);
  assert.ok(r.error);
});

test("runProcess returns the tail of the output and the exit code", async () => {
  const p = script("out.mjs", `process.stdin.on("data", (d) => { console.log("x".repeat(100) + "end:" + d); });`);
  const r = await runProcess({ command: process.execPath, args: [p], cwd: dir, shell: false, stdin: "hello" }, { timeoutMs: 20_000, tail: 20 });
  assert.equal(r.code, 0);
  assert.equal(r.output.length <= 20, true);
  assert.match(r.output, /end:hello/);
  assert.equal(r.timedOut, false);
});

test("runProcess kills a process that overruns and says so", async () => {
  const p = script("hang.mjs", `setInterval(() => {}, 1000);`);
  const r = await runProcess({ command: process.execPath, args: [p], cwd: dir, shell: false }, { timeoutMs: 300, tail: 100 });
  assert.equal(r.timedOut, true);
});

test("runProcess reports a command that cannot start", async () => {
  const r = await runProcess({ command: "definitely-not-a-real-command-xyz", args: [], cwd: dir, shell: false }, { timeoutMs: 5000, tail: 100 });
  assert.equal(r.code, null);
  assert.ok(r.error);
});

test("startBackground writes the process output to the log file and returns its pid", async () => {
  const p = script("bg.mjs", `console.log("started");`);
  const log = join(dir, "bg.log");
  const r = startBackground({ command: process.execPath, args: [p], shell: false, cwd: dir, logFile: log, detached: false, unref: true });
  assert.ok(r.pid);
  for (let i = 0; i < 50 && !readFileSync(log, "utf8").includes("started"); i++) await new Promise((x) => setTimeout(x, 100));
  assert.match(readFileSync(log, "utf8"), /started/);
});
