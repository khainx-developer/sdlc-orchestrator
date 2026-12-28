import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "sdlc-edit-"));
process.env.SDLC_DATA_DIR = dir;
process.env.SDLC_CONFIG = join(dir, "config.json");
const { Workflow } = await import("../plugins/sdlc/workflow/service.js");
const { tasksCommand } = await import("../cli/commands/tasks.js");

const flags = { files_affected: 1, has_precedent: true, breaking: false, reversible: true, requirement_clarity: "high" as const };
const wf = new Workflow();
const create = () => wf.createTask({ project_root: dir, title: "old title", description: "old text", source: "adhoc", flags });

test("editTask changes only the given fields and refuses an empty edit or title", () => {
  const { task_id } = create();
  const t = wf.editTask(task_id, { description: "new text" }, "developer");
  assert.equal(t.title, "old title");
  assert.equal(t.description, "new text");
  assert.throws(() => wf.editTask(task_id, {}, "developer"), /nothing to change/);
  assert.throws(() => wf.editTask(task_id, { title: "  " }, "developer"), /must not be empty/);
});

test("tasks edit is refused outside an interactive terminal", () => {
  const { task_id } = create();
  tasksCommand(["edit", task_id, "--title", "new title"], false);
  assert.equal(process.exitCode, 1);
  process.exitCode = 0;
  assert.equal(wf.getTask(task_id).title, "old title");
  tasksCommand(["edit", task_id, "--title", "new title"], true);
  assert.equal(wf.getTask(task_id).title, "new title");
});

test("the agent can edit a task in progress but not reword it past the never-autonomous list", () => {
  const { task_id } = create();
  wf.setDispatch(task_id, "d_00000001", "in-flight");
  assert.equal(wf.editTaskFromAgent(task_id, { description: "add auth to the page" }).description, "add auth to the page");
  assert.throws(() => wf.editTaskFromAgent(task_id, { description: "add a login check to the page" }), /removes 'auth'/);
  assert.throws(() => wf.editTaskFromAgent(task_id, { description: "Kind: investigation\nadd auth" }), /Kind/);
  assert.equal(wf.getTask(task_id).description, "add auth to the page");
  assert.equal(wf.editTask(task_id, { description: "add a login check" }, "developer").description, "add a login check");
});
