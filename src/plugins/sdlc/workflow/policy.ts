import { z } from "zod";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, copyFileSync, mkdirSync, renameSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { writeFileAtomic, withFileLock } from "../../../shared/fs-safe.js";
import { teamDir } from "../../../config/config.js";
import { DEFAULT_TRIAGE } from "./triage.js";

const VERIFICATION = "verification";
const BUG_ANALYSIS = "bug-analysis";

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

export const ROUTE_NAMES = ["full", "light", "direct", "answer"] as const;
export type RouteName = (typeof ROUTE_NAMES)[number];

const RouteSchema = z.object({
  stages: z.array(z.string()),
  tier: z.enum(["small", "medium", "large"]),
  dispatch: z.enum(["coding", "analysis"]),
});
export type Route = z.infer<typeof RouteSchema>;

const RoutesSchema = z.object({ full: RouteSchema, light: RouteSchema, direct: RouteSchema, answer: RouteSchema }).strict();

export const PolicySchema = z
  .object({
    version: z.string(),
    stages: z.array(z.string()).min(1),
    terminal_stages: z.array(z.string()),
    transitions: z.record(z.string(), z.array(z.string())),
    heavy_pipeline: z.array(z.string()),
    routes: RoutesSchema,
    light_start_stage: z.string(),
    heavy_start_stage: z.string(),
    requires_human_approval: z.array(Gate),
    interactive_answers: z.enum(["ask", "accept_suggested"]).default("accept_suggested"),
    max_test_retries: z.number().int().min(0),
    max_dispatch_retries: z.number().int().min(0),
    pr_feedback_retry_limit: z.number().int().min(0).default(2),
    ci_retry_limit: z.number().int().min(0).default(1),
    review_retry_limit: z.number().int().min(0).default(2),
    spec_wrong_return_to: z.array(z.string()).default(["requirement", "design", "plan"]),
    max_spec_wrong_returns: z.number().int().min(0).default(2),
    edge_case_review_after: z.number().int().min(0).default(5),
    lesson_mining: z.boolean().default(true),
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
    for (const [name, r] of Object.entries(p.routes)) {
      for (const s of r.stages) if (!known.has(s)) bad(`routes.${name}: unknown stage '${s}'`);
      if (new Set(r.stages).size !== r.stages.length) bad(`routes.${name}: a stage is listed twice`);
      if (r.stages.some((s) => !known.has(s))) continue;
      const chain = r.dispatch === "coding" ? [...r.stages, "implementation"] : r.stages;
      if (r.dispatch === "coding" && !known.has("implementation")) bad(`routes.${name}: the policy has no 'implementation' stage`);
      if (r.dispatch === "analysis" && !r.stages.length) bad(`routes.${name}: an analysis route needs at least one stage`);
      for (let i = 0; i + 1 < chain.length; i++)
        if (!(p.transitions[chain[i]] ?? []).includes(chain[i + 1])) bad(`routes.${name}: '${chain[i]}' cannot be followed by '${chain[i + 1]}' (transitions)`);
      if (r.dispatch === "analysis" && r.stages.length) {
        const last = r.stages[r.stages.length - 1];
        if (!(p.transitions[last] ?? []).some((t) => p.terminal_stages.includes(t) && t !== "cancelled")) bad(`routes.${name}: '${last}' cannot reach a terminal stage other than cancelled, so the route cannot end`);
      }
    }
    if (known.has(VERIFICATION)) {
      const g = p.requires_human_approval.find((x) => x.stage === VERIFICATION);
      if (!g) bad("the verification stage needs a human approval gate");
      else if (g.when !== "always") bad("the verification gate must be 'always'");
      else if (g.auto_approve_after_hours != null) bad("the verification gate cannot auto-approve");
    }
  });
export type Policy = z.infer<typeof PolicySchema>;

const here = dirname(fileURLToPath(import.meta.url));
const defaultPolicyPath = join(here, "..", "..", "..", "..", "config", "policy.default.json");

export function shippedRoutes(): Policy["routes"] {
  return defaults().routes;
}

export function policyPath(): string {
  return join(teamDir(), "policy.json");
}

function addUnique(list: unknown, item: string, before?: string): void {
  if (!Array.isArray(list) || list.includes(item)) return;
  const at = before ? list.indexOf(before) : -1;
  if (at >= 0) list.splice(at, 0, item);
  else list.push(item);
}

function defaultRoutes(heavy: string[]) {
  return {
    full: { stages: [...heavy], tier: "large", dispatch: "coding" },
    light: { stages: ["requirement", "plan"], tier: "medium", dispatch: "coding" },
    direct: { stages: [], tier: "small", dispatch: "coding" },
    answer: { stages: ["requirement"], tier: "small", dispatch: "analysis" },
  };
}

function migrate(raw: any): any {
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.stages)) return raw;
  if (!raw.routes) raw.routes = defaultRoutes(Array.isArray(raw.heavy_pipeline) ? raw.heavy_pipeline : []);
  if (raw.transitions && typeof raw.transitions === "object" && Array.isArray(raw.transitions.requirement) && raw.stages.includes("done")) addUnique(raw.transitions.requirement, "done", "cancelled");
  if (!raw.stages.includes(BUG_ANALYSIS)) {
    raw.stages.push(BUG_ANALYSIS);
    if (raw.transitions && typeof raw.transitions === "object") raw.transitions[BUG_ANALYSIS] ??= [];
  }
  if (!raw.stages.includes(VERIFICATION)) {
    const terminal = Array.isArray(raw.terminal_stages) ? raw.stages.findIndex((s: string) => raw.terminal_stages.includes(s)) : -1;
    const at = raw.stages.includes("review") ? raw.stages.indexOf("review") : terminal >= 0 ? terminal : raw.stages.length;
    raw.stages.splice(at, 0, VERIFICATION);
  }
  if (raw.transitions && typeof raw.transitions === "object") {
    addUnique(raw.transitions.test, VERIFICATION, "review");
    if (!(VERIFICATION in raw.transitions)) {
      const next = ["implementation", "review", "cancelled"].filter((s) => raw.stages.includes(s));
      raw.transitions[VERIFICATION] = next;
    }
  }
  if (Array.isArray(raw.requires_human_approval) && !raw.requires_human_approval.some((g: any) => g?.stage === VERIFICATION))
    raw.requires_human_approval.push({ stage: VERIFICATION, when: "always", auto_approve_after_hours: null });
  return raw;
}

let defaultsCache: any;

function defaults(): any {
  defaultsCache ??= JSON.parse(readFileSync(defaultPolicyPath, "utf8"));
  return defaultsCache;
}

function addShippedStages(raw: any, def: any): any {
  const out = structuredClone(raw);
  if (!Array.isArray(out?.stages)) return out;
  const added: string[] = def.stages.filter((s: string) => !out.stages.includes(s));
  def.stages.forEach((s: string, i: number) => {
    if (!added.includes(s)) return;
    const before = def.stages.slice(0, i).reverse().find((p: string) => out.stages.includes(p));
    out.stages.splice(before === undefined ? 0 : out.stages.indexOf(before) + 1, 0, s);
  });
  out.transitions ??= {};
  for (const s of added) out.transitions[s] = (def.transitions[s] ?? []).filter((t: string) => out.stages.includes(t));
  if (Array.isArray(out.requires_human_approval))
    for (const g of def.requires_human_approval)
      if (added.includes(g.stage) && !out.requires_human_approval.some((x: any) => x?.stage === g.stage)) out.requires_human_approval.push(g);
  return out;
}

export function loadPolicy(): Policy {
  const p = policyPath();
  if (!existsSync(p)) { mkdirSync(dirname(p), { recursive: true }); const t = `${p}.${process.pid}.tmp`; copyFileSync(defaultPolicyPath, t); renameSync(t, p); }
  return PolicySchema.parse(migrate(JSON.parse(readFileSync(p, "utf8"))));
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
  loadPolicy();
  return withFileLock(policyPath(), () => {
    const next = PolicySchema.parse(merge(loadPolicy(), patch));
    writeFileAtomic(policyPath(), JSON.stringify(next, null, 2));
    return next;
  });
}

export interface PolicyRefresh { changed: boolean; added: string[]; backup?: string }

export function refreshPolicyFile(opts: { dryRun?: boolean } = {}): PolicyRefresh {
  const p = policyPath();
  if (!existsSync(p)) {
    if (!opts.dryRun) loadPolicy();
    return { changed: true, added: ["the default policy"] };
  }
  return withFileLock(p, () => {
    const raw = JSON.parse(readFileSync(p, "utf8"));
    const next = addShippedStages(migrate(structuredClone(raw)), defaults());
    PolicySchema.parse(next);
    if (JSON.stringify(next) === JSON.stringify(raw)) return { changed: false, added: [] };
    const added = [
      ...next.stages.filter((s: string) => !raw.stages?.includes(s)).map((s: string) => `stage ${s}`),
      ...next.requires_human_approval.filter((g: { stage: string }) => !raw.requires_human_approval?.some((x: any) => x?.stage === g.stage)).map((g: { stage: string }) => `gate ${g.stage}`),
    ];
    if (opts.dryRun) return { changed: true, added };
    copyFileSync(p, `${p}.bak`);
    writeFileAtomic(p, JSON.stringify(next, null, 2));
    return { changed: true, added, backup: `${p}.bak` };
  });
}

export function applyPolicyPatch(patch: unknown): { ok: true; version: string } {
  return { ok: true, version: policyVersion(updatePolicy(patch)) };
}

export function policyView(): { version: string; policy: Policy } {
  const policy = loadPolicy();
  return { version: policyVersion(policy), policy };
}
