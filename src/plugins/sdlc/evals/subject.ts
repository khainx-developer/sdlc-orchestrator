import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { analysisPrompt, loadSkill } from "../dispatch/prompt.js";
import { agentPrompt } from "../install/agent.js";

export const AGENT_SUBJECT = "orchestrator";

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");

const firstCallPrompt = (system: string, situation: string) => `You are being tested on one decision. Below are your system prompt and a situation. No tool works in this session: do not call any tool and do not read or change any file. Say which tool call you would make first.

=== SYSTEM PROMPT ===
${system}
=== END SYSTEM PROMPT ===

=== SITUATION ===
${situation}
=== END SITUATION ===

Your FINAL message must be exactly one line, placed between a line containing exactly <<<ARTIFACT and a line containing exactly ARTIFACT>>>:
FIRST_CALL: tool_name(arguments)
If you would reply without calling a tool, the line is: FIRST_CALL: none
`;

export function evalSubject(c: { skill: string; instructions: string }, projectRoot: string, skillsDir: string): { version: string; prompt: string } {
  if (c.skill === AGENT_SUBJECT) {
    const system = agentPrompt(packageRoot);
    return { version: `${AGENT_SUBJECT}@${createHash("sha1").update(system).digest("hex").slice(0, 8)}`, prompt: firstCallPrompt(system, c.instructions) };
  }
  const skill = loadSkill(c.skill, skillsDir);
  return { version: skill.version, prompt: analysisPrompt({ skill: c.skill, skillBody: skill.body, instructions: c.instructions, projectRoot, readRoots: [] }) };
}
