import { test } from "node:test";
import assert from "node:assert/strict";
import { settleExecution, type ExecutionOutcome } from "../ai-factory-core/execution/execute.js";

const outcome = (code: number | null, extra: Partial<ExecutionOutcome> = {}): ExecutionOutcome => ({ code, stdout: "", stderr: "", combined: "", bytes: 0, ...extra });
const accept = async () => ({ rejected: false });
const reject = async () => ({ rejected: true });

test("a clean exit that the plugin accepts is completed", async () => {
  assert.equal((await settleExecution(outcome(0), accept, () => undefined)).status, "completed");
});

test("a clean exit that the plugin rejects is failed", async () => {
  assert.equal((await settleExecution(outcome(0), reject, () => undefined)).status, "failed");
});

test("a non-zero exit is failed, and the plugin review still runs", async () => {
  let reviewed = false;
  const r = await settleExecution(outcome(2), async () => { reviewed = true; return { rejected: false }; }, () => undefined);
  assert.equal(r.status, "failed");
  assert.equal(reviewed, true);
});

test("an error set while the worker ran or while the review ran makes it failed", async () => {
  let error: string | undefined;
  assert.equal((await settleExecution(outcome(0), accept, () => "timed out after 1 min")).status, "failed");
  assert.equal((await settleExecution(outcome(0), async () => { error = "late"; return { rejected: false }; }, () => error)).status, "failed");
});

test("a process that could not start is failed", async () => {
  assert.equal((await settleExecution(outcome(null, { spawnError: new Error("ENOENT") }), accept, () => undefined)).status, "failed");
});

test("the outcome is handed to the review unchanged", async () => {
  const o = outcome(0, { stdout: "hi" });
  let seen: ExecutionOutcome | undefined;
  await settleExecution(o, async (x) => { seen = x; return { rejected: false }; }, () => undefined);
  assert.equal(seen, o);
});
