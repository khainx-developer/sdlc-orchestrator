import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { childRepos, teamDir, workspaceOf } from "../../../config/config.js";
import { WorkflowError } from "../../../shared/errors.js";
import { withFileLock, writeFileAtomic } from "../../../shared/fs-safe.js";
import { slugFor } from "./learnings.js";

export const MAX_ACTIVE_DECISIONS = 30;
export const DECISIONS_DIR = "decisions";

const DecisionSchema = z.object({
  id: z.string().regex(/^[DWG]\d+$/),
  rule: z.string().min(1),
  why: z.string().nullable().default(null),
  decided_by: z.string(),
  source_task_id: z.string().nullable().default(null),
  created_at: z.string(),
  status: z.enum(["active", "retired"]),
  retired_at: z.string().nullable().default(null),
  retired_by: z.string().nullable().default(null),
  retired_reason: z.string().nullable().default(null),
});
const FileSchema = z.object({ decisions: z.array(DecisionSchema) });

export type Decision = z.infer<typeof DecisionSchema>;

export function decisionsFile(projectRoot?: string): string {
  const dir = join(teamDir(), DECISIONS_DIR);
  mkdirSync(dir, { recursive: true });
  return join(dir, `${projectRoot ? slugFor(projectRoot) : "_global"}.json`);
}

function read(file: string): Decision[] {
  if (!existsSync(file)) return [];
  try {
    return FileSchema.parse(JSON.parse(readFileSync(file, "utf8"))).decisions;
  } catch (e: any) {
    throw new WorkflowError(`the decisions file ${file} cannot be read, so its rules cannot be enforced; fix it by hand: ${String(e?.message ?? e).slice(0, 300)}`);
  }
}

const save = (file: string, decisions: Decision[]) => writeFileAtomic(file, `${JSON.stringify({ decisions }, null, 2)}\n`);

const prefixFor = (projectRoot?: string) => (!projectRoot ? "G" : childRepos(projectRoot).length ? "W" : "D");

export function activeDecisions(projectRoot: string): Decision[] {
  const workspace = workspaceOf(projectRoot);
  const files = [decisionsFile(projectRoot), ...(workspace ? [decisionsFile(workspace)] : []), decisionsFile()];
  return files.flatMap(read).filter((d) => d.status === "active");
}

export function decisionsText(projectRoot: string): string | null {
  const text = activeDecisions(projectRoot).map((d) => `- ${d.id}: ${d.rule}${d.why ? `\n  Why: ${d.why}` : ""}`).join("\n");
  return text || null;
}

export function addDecision(a: { rule: string; why: string | null; decided_by: string; source_task_id: string | null }, projectRoot?: string): { decision: Decision; duplicate: boolean; file: string } {
  const file = decisionsFile(projectRoot);
  return withFileLock(file, () => {
    const all = read(file);
    const active = all.filter((d) => d.status === "active");
    const same = active.find((d) => d.rule.toLowerCase() === a.rule.toLowerCase());
    if (same) return { decision: same, duplicate: true, file };
    if (active.length >= MAX_ACTIVE_DECISIONS)
      throw new WorkflowError(`${active.length} decisions are in force here (cap ${MAX_ACTIVE_DECISIONS}), and every one goes into every session; retire or merge one first (retire_decision)`);
    const highest = Math.max(0, ...all.map((d) => Number(d.id.slice(1))));
    const decision: Decision = { id: `${prefixFor(projectRoot)}${highest + 1}`, ...a, created_at: new Date().toISOString(), status: "active", retired_at: null, retired_by: null, retired_reason: null };
    save(file, [...all, decision]);
    return { decision, duplicate: false, file };
  });
}

export function retireDecision(id: string, by: string, reason: string, projectRoot?: string): Decision {
  const file = decisionsFile(projectRoot);
  return withFileLock(file, () => {
    const all = read(file);
    const hit = all.find((d) => d.id === id.toUpperCase());
    if (!hit) throw new WorkflowError(`no decision ${id} here (${all.filter((d) => d.status === "active").map((d) => d.id).join(", ") || "none in force"})`);
    if (hit.status === "retired") throw new WorkflowError(`decision ${hit.id} is already retired`);
    const retired: Decision = { ...hit, status: "retired", retired_at: new Date().toISOString(), retired_by: by, retired_reason: reason };
    save(file, all.map((d) => (d === hit ? retired : d)));
    return retired;
  });
}

export function listDecisionsIn(projectRoot?: string): Decision[] {
  return read(decisionsFile(projectRoot));
}
