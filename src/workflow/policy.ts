import { z } from "zod";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, copyFileSync, mkdirSync, renameSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { writeFileAtomic, withFileLock } from "../shared/fs-safe.js";
import { teamDir } from "../config/config.js";
import { DEFAULT_TRIAGE } from "./triage.js";

const Gate = z.object({
  stage: z.string(),
  when: z.enum(["always", "risky"]).default("risky"),
  auto_approve_after_hours: z.number().positive().nullable().optional(),
});

const AutonomySchema = z.object({
  enabled: z.boolean().default(true),
  answer_questions: z.enum(["accept_suggested", "park"]).default("accept_suggested"),
  plan_gate: z.enum(["auto_approve", "park"]).default("auto_approve"),
  breakdown: z.enum(["auto_approve", "park"]).default("auto_approve"),
  max_children: z.number().int().min(1).default(6),
  never_autonomous: z
    .object({
      breaking: z.boolean().default(true),
      irreversible: z.boolean().default(true),
      keywords: z.array(z.string()).default(["migration", "auth", "payment", "secret", "delete", "drop table"]),
    })
    .prefault({}),
  max_attempts_per_task: z.number().int().min(1).default(4),
  max_dispatches_per_run: z.number().int().min(1).default(40),
  max_turns_per_run: z.number().int().min(1).default(100),
  max_hours_per_run: z.number().positive().default(8),
});
export type AutonomyPolicy = z.infer<typeof AutonomySchema>;

export const PolicySchema = z
  .object({
    version: z.string(),
    stages: z.array(z.string()).min(1),
    terminal_stages: z.array(z.string()),
    transitions: z.record(z.string(), z.array(z.string())),
    heavy_pipeline: z.array(z.string()),
    light_start_stage: z.string(),
    heavy_start_stage: z.string(),
    requires_human_approval: z.array(Gate),
    max_test_retries: z.number().int().min(0),
    max_dispatch_retries: z.number().int().min(0),
    pr_feedback_retry_limit: z.number().int().min(0).default(2),
    ci_retry_limit: z.number().int().min(0).default(1),
    review_retry_limit: z.number().int().min(0).default(2),
    spec_wrong_return_to: z.array(z.string()).default(["requirement", "design", "plan"]),
    max_spec_wrong_returns: z.number().int().min(0).default(2),
    edge_case_review_after: z.number().int().min(0).default(5),
    triage: z
      .object({
        heavy_files_affected: z.number().int().min(1).default(DEFAULT_TRIAGE.heavy_files_affected),
        heavy_no_precedent_files: z.number().int().min(1).default(DEFAULT_TRIAGE.heavy_no_precedent_files),
      })
      .prefault({}),
    autonomy: AutonomySchema.prefault({}),
    sync_jira_status: z.boolean(),
    jira_checkpoints: z.record(z.string(), z.string()),
  })
  .superRefine((p, ctx) => {
    const known = new Set(p.stages);
    const bad = (m: string) => ctx.addIssue({ code: "custom", message: m });
    for (const [from, tos] of Object.entries(p.transitions)) {
      if (!known.has(from)) bad(`transitions: unknown stage '${from}'`);
      for (const t of tos) if (!known.has(t)) bad(`transitions.${from}: unknown target '${t}'`);
    }
    for (const s of p.stages) if (!(s in p.transitions)) bad(`transitions: missing entry for stage '${s}'`);
    for (const s of [...p.terminal_stages, ...p.heavy_pipeline, p.light_start_stage, p.heavy_start_stage])
      if (!known.has(s)) bad(`unknown stage '${s}' referenced`);
    for (const g of p.requires_human_approval) if (!known.has(g.stage)) bad(`gate: unknown stage '${g.stage}'`);
    for (const s of p.spec_wrong_return_to) if (!known.has(s)) bad(`spec_wrong_return_to: unknown stage '${s}'`);
  });
export type Policy = z.infer<typeof PolicySchema>;

const here = dirname(fileURLToPath(import.meta.url));
const defaultPolicyPath = join(here, "..", "..", "config", "policy.default.json");

export function policyPath(): string {
  return join(teamDir(), "policy.json");
}

export function loadPolicy(): Policy {
  const p = policyPath();
  if (!existsSync(p)) { mkdirSync(dirname(p), { recursive: true }); const t = `${p}.${process.pid}.tmp`; copyFileSync(defaultPolicyPath, t); renameSync(t, p); }
  return PolicySchema.parse(JSON.parse(readFileSync(p, "utf8")));
}

export function policyVersion(p: Policy): string {
  return `${p.version}-${createHash("sha1").update(JSON.stringify(p)).digest("hex").slice(0, 8)}`;
}

function merge(base: any, patch: any): any {
  if (patch === null || typeof patch !== "object" || Array.isArray(patch)) return patch;
  const out = { ...(base ?? {}) };
  for (const [k, v] of Object.entries(patch)) out[k] = merge(out[k], v);
  return out;
}

export function updatePolicy(patch: unknown): Policy {
  loadPolicy(); // make sure the file exists before locking it
  return withFileLock(policyPath(), () => {
    const next = PolicySchema.parse(merge(loadPolicy(), patch));
    writeFileAtomic(policyPath(), JSON.stringify(next, null, 2));
    return next;
  });
}
