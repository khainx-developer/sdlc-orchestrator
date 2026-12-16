import { requireGitRepo } from "./target.js";
import { existingWorktree } from "./checkout.js";
import { detectTestCommand, startTestDispatch } from "./runner.js";

export function startTestRun(task_id: string, project_root: string, expect_fail = false) {
  requireGitRepo(project_root);
  const command = detectTestCommand(project_root);
  if (!command) throw new Error(`no test command detected for ${project_root}; set projects."<root>".test_command in config.json`);
  const m = startTestDispatch(task_id, project_root, command, expect_fail, existingWorktree(project_root, task_id));
  return { dispatch_id: m.dispatch_id, command, status: m.status };
}
