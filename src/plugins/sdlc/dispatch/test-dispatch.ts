import { randomUUID } from "node:crypto";
import { mkdirSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { dispatchDir, writeDispatchRecord, type DispatchMeta } from "../stores/dispatch-store.js";
import { projectConfig } from "../../../config/config.js";
import { localRuntime, runCommand } from "../../../ai-factory-core/client.js";
import { classifyTestRun } from "./guards.js";

import { running } from "./live-dispatches.js";
import { ownerStamp } from "./owner.js";

const save = writeDispatchRecord;

export function detectTestCommand(root: string): string | null {
  const cfg = projectConfig(root)?.test_command;
  if (cfg) return cfg;
  if (existsSync(join(root, "package.json"))) return "npm test";
  if (existsSync(join(root, "pom.xml"))) return "mvn -q test";
  if (existsSync(join(root, "gradlew")) || existsSync(join(root, "build.gradle"))) return "gradle test";
  if (existsSync(join(root, "pyproject.toml")) || existsSync(join(root, "pytest.ini"))) return "pytest -q";
  if (existsSync(join(root, "go.mod"))) return "go test ./...";
  if (readdirHas(root, /\.sln$/)) return "dotnet test";
  return null;
}
function readdirHas(dir: string, re: RegExp) {
  try { return readdirSync(dir).some((f: string) => re.test(f)); } catch { return false; }
}

export function startTestDispatch(task_id: string, root: string, command: string, expectFail = false, workDir?: string): DispatchMeta {
  const id = `d_${randomUUID().slice(0, 8)}`;
  mkdirSync(dispatchDir(id), { recursive: true });
  const meta: DispatchMeta = { dispatch_id: id, kind: "test", task_id, platform: "shell", project_root: root, status: "in-flight", started_at: new Date().toISOString(), worktree: workDir, ...ownerStamp() };
  const run = runCommand(localRuntime, { command, cwd: workDir ?? root });
  meta.pid = run.pid;
  save(meta);
  running.set(id, { meta, pid: run.pid, runtime: localRuntime });
  void run.done.then((r) => {
    meta.finished_at = new Date().toISOString();
    meta.duration_ms = Date.parse(meta.finished_at) - Date.parse(meta.started_at);
    meta.exit_code = r.code;
    meta.output = r.output.slice(-8000);
    meta.passed = r.code === 0;
    if (r.error) meta.error = r.error;
    if (expectFail) meta.verdict = r.error ? "broken" : classifyTestRun(r.code === 0, r.output);
    meta.status = r.code === 0 ? "completed" : "failed";
    save(meta);
    running.delete(id);
  });
  return meta;
}

