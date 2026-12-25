import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { InstallTarget } from "./types.js";

const INLINE_SKILLS = ["triage-task", "jira-intake", "github-issue-intake", "edge-case-review"];

export function agentPrompt(packageRoot: string): string {
  const inlineSkills = INLINE_SKILLS.map((n) =>
    readFileSync(join(packageRoot, "orchestrator-agent", "skills", n, "SKILL.md"), "utf8").replace(/^---[\s\S]*?---\s*/, "")
  ).join("\n\n");
  return readFileSync(join(packageRoot, "orchestrator-agent", "SYSTEM_PROMPT.md"), "utf8") +
    "\n\n# Built-in skills (already loaded below)\nThe skills named in this prompt (`triage-task`, `jira-intake`, `github-issue-intake`, `edge-case-review`) are written out in full here. " +
    "Never search the repository or disk for skill files, and never ask the user for them. The repository's own skills are used by dispatched coding sessions, not by you.\n\n" +
    inlineSkills;
}

const FRONT_MATTER: Record<InstallTarget, string> = {
  "copilot-cli": "---\ndescription: SDLC orchestrator. Triages tasks and drives requirement, design, plan, implementation, test and review across AI platforms.\n---\n",
  claude: "---\nname: sdlc-orchestrator\ndescription: SDLC orchestrator. Use proactively for any ticket, story, bug, feature request or task that should move through requirement, design, plan, implementation, test and review, and whenever the user mentions a task id, a Jira key or the sdlc workflow. Also use to resume or inspect tasks.\ndisallowedTools: Edit, Write, NotebookEdit\n---\n",
  cursor: "---\nname: sdlc-orchestrator\ndescription: SDLC orchestrator. Use proactively, and always, for any ticket, story, bug, feature request or task that should move through requirement, design, plan, implementation, test and review, and whenever the user mentions a task id, a Jira key or the sdlc workflow. Triages tasks and drives the stages across AI platforms.\n---\n",
};

export const agentFile = (target: InstallTarget, prompt: string): string => FRONT_MATTER[target] + prompt;

export const CLAUDE_COMMAND_NAME = "sdlc-orchestrator";

export const claudeCommandFile = (): string =>
  "---\ndescription: Hand a task to the sdlc-orchestrator agent\nargument-hint: <task, ticket key or task id>\n---\n" +
  "Use the sdlc-orchestrator agent for this request. Pass it on unchanged.\n\n$ARGUMENTS\n\n" +
  "If the request above is empty, ask the agent to list the pending tasks and the next step of each.\n";
