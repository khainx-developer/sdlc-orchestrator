import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { listPlaybooks, readPlaybook, bundledPlaybooksDir } from "../plugins/sdlc/stores/playbooks.js";

const prompt = readFileSync(join(bundledPlaybooksDir, "..", "SYSTEM_PROMPT.md"), "utf8");

test("every bundled playbook is readable and named in the system prompt", () => {
  const names = listPlaybooks();
  assert.deepEqual(names, ["autonomous", "configuration", "project-knowledge", "remove-task"]);
  for (const n of names) {
    assert.ok(readPlaybook(n).length > 200, `${n} has content`);
    assert.ok(prompt.includes(`\`${n}\``), `the prompt points at ${n}`);
  }
});

test("a playbook name cannot escape the folder or name a missing file", () => {
  assert.throws(() => readPlaybook("../SYSTEM_PROMPT"), /invalid playbook name/);
  assert.throws(() => readPlaybook("nope"), /not found; available: autonomous/);
});

test("the moved sections are no longer in the always-loaded prompt", () => {
  assert.ok(!prompt.includes("## Project knowledge"));
  assert.ok(!prompt.includes("## Changing configuration"));
  assert.ok(!prompt.includes("## Removing a task"));
});

test("there is no Confluence sync: neither the playbook nor the knowledge tools mention it", () => {
  assert.ok(!/confluence/i.test(readPlaybook("project-knowledge")));
  assert.ok(!/confluence/i.test(prompt));
  const server = readFileSync(join(bundledPlaybooksDir, "..", "..", "src", "mcp", "dispatch", "knowledge-tools.ts"), "utf8");
  assert.ok(!/confluence/i.test(server));
});
