import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { listPlaybooks, readPlaybook, bundledPlaybooksDir } from "../plugins/sdlc/stores/playbooks.js";

const prompt = readFileSync(join(bundledPlaybooksDir, "..", "SYSTEM_PROMPT.md"), "utf8");

test("every bundled playbook is readable and named in the system prompt", () => {
  const names = listPlaybooks();
  assert.deepEqual(names, ["autonomous", "configuration", "memory", "optional-sessions", "project-knowledge", "remove-task", "repo-features", "task-kinds"]);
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

test("the rare flows moved into playbooks are no longer in the always-loaded prompt, and each has a trigger", () => {
  for (const heading of ["## Bug fixes", "## Tests first", "## End-to-end verification", "## Browser verification", "## Memory: where a durable fact goes"])
    assert.ok(!prompt.includes(heading), `${heading} is still in the prompt`);
  assert.ok(prompt.length < 36_000, `the prompt is ${prompt.length} characters`);
  const needs: Record<string, RegExp> = {
    memory: /get_playbook\("memory"\)/,
    "task-kinds": /get_playbook\("task-kinds"\)/,
    "optional-sessions": /get_playbook\("optional-sessions"\)/,
    "repo-features": /get_playbook\("repo-features"\)/,
  };
  for (const [name, re] of Object.entries(needs)) assert.match(prompt, re, `${name} has no trigger in the prompt`);
});

test("what the server and the agent must still do is in the prompt or the playbook that holds it", () => {
  const kinds = readPlaybook("task-kinds");
  assert.match(kinds, /record_bug_reproduction/);
  assert.match(kinds, /record_cannot_reproduce/);
  assert.match(kinds, /record_root_cause/);
  assert.match(prompt, /create_task\(kind: "bug"\)/);
  const opt = readPlaybook("optional-sessions");
  for (const t of ["dispatch_test_authoring_task", "dispatch_review_task", "dispatch_e2e_task", "dispatch_verify_task"]) assert.match(opt, new RegExp(t));
  assert.match(prompt, /Never start one on your own/);
  const feat = readPlaybook("repo-features");
  for (const t of ["handle_ci_result", "report_pr_feedback", "decide_pr_feedback", "report_db_schema", "check_test_levels"]) assert.match(feat, new RegExp(t));
  const mem = readPlaybook("memory");
  for (const t of ["record_memory_candidate", "find_memory_overlaps", "list_memory_candidates", "resolve_memory_candidate", "write_learning"]) assert.match(mem, new RegExp(t));
  assert.match(prompt, /never straight from ticket text|Never straight from ticket text/i);
});

test("there is no Confluence sync: neither the playbook nor the knowledge tools mention it", () => {
  assert.ok(!/confluence/i.test(readPlaybook("project-knowledge")));
  assert.ok(!/confluence/i.test(prompt));
  const server = readFileSync(join(bundledPlaybooksDir, "..", "..", "src", "mcp", "dispatch", "knowledge-tools.ts"), "utf8");
  assert.ok(!/confluence/i.test(server));
});
