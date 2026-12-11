import { existsSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { redactSecrets } from "../config/redact.js";
import type { Handover } from "../stores/verify-state.js";

export type Verdict = "met" | "not met" | "not verifiable";

export interface ParsedCriterion { id: string; verdict: string; text: string; evidence: string[] }
export interface ManualStep { n: number; reason: string; done_at: string; note?: string }

const VERDICTS: readonly string[] = ["met", "not met", "not verifiable"];
const RANK: Record<string, number> = { "not verifiable": 0, "not met": 1, met: 2 };
const CRITERION_LINE = /^\s*[-*]\s+\*\*(AC\d+)\*\*\s*(.*)$/i;

const clean = (s: string) => redactSecrets(s).text.replace(/\s+/g, " ").trim();
const idNumber = (id: string) => Number(id.slice(2));

function sections(md: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  let current: string[] | null = null;
  for (const line of md.split(/\r?\n/)) {
    const h = /^##\s+(.+?)\s*$/.exec(line);
    if (h) { current = []; out.set(h[1].toLowerCase(), current); continue; }
    if (/^#\s/.test(line)) { current = null; continue; }
    current?.push(line);
  }
  return out;
}

function parseEvidence(segment: string): string[] {
  const body = segment.replace(/^evidence:\s*/i, "");
  const quoted = [...body.matchAll(/`([^`]+)`/g)].map((m) => m[1].trim()).filter(Boolean);
  if (quoted.length) return quoted;
  return body.split(",").map((s) => s.trim()).filter(Boolean);
}

function parseCriterion(line: string): ParsedCriterion | null {
  const m = CRITERION_LINE.exec(line);
  if (!m) return null;
  const parts = m[2].replace(/^\s*—\s*/, "").split(/\s+—(?:\s+|$)/);
  const verdict = (parts.shift() ?? "").trim();
  const evidenceAt = parts.findIndex((p) => /^evidence:/i.test(p.trim()));
  const evidence = evidenceAt >= 0 ? parseEvidence(parts.splice(evidenceAt, parts.length - evidenceAt).join(" — ")) : [];
  return { id: m[1].toUpperCase(), verdict, text: parts.join(" — ").trim(), evidence };
}

export function parseVerification(md: string): { title: string; criteria: ParsedCriterion[]; defects: string[] } {
  const title = /^#\s+Verification:\s*(.*?)\s*$/im.exec(md)?.[1] ?? "";
  const secs = sections(md);
  const criteria = (secs.get("criteria") ?? []).map(parseCriterion).filter((c): c is ParsedCriterion => c !== null);
  const defects = (secs.get("defects found") ?? [])
    .map((l) => /^\s*[-*]\s+(.+)$/.exec(l)?.[1].trim())
    .filter((d): d is string => !!d && !/^none\.?$/i.test(d));
  return { title, criteria, defects };
}

function insideRoot(root: string, file: string): boolean {
  const rel = relative(root, file);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

function evidenceProblem(evidenceRoot: string, id: string, raw: string): string | null {
  let root: string;
  try { root = realpathSync.native(evidenceRoot); } catch { return `${id}: the evidence folder does not exist`; }
  const abs = resolve(evidenceRoot, raw);
  let real: string;
  try { real = realpathSync.native(abs); } catch { return `${id}: evidence file not found: ${raw}`; }
  if (!insideRoot(root, real)) return `${id}: evidence path is outside the evidence folder: ${raw}`;
  if (!existsSync(real) || !statSync(real).isFile()) return `${id}: evidence is not a file: ${raw}`;
  return null;
}

export function renderVerification(a: { title: string; meta: Record<string, string>; criteria: ParsedCriterion[]; steps: ManualStep[]; defects: string[] }): string {
  const count = (v: string) => a.criteria.filter((c) => c.verdict === v).length;
  const ordered = [...a.criteria].sort((x, y) => (RANK[x.verdict] ?? 3) - (RANK[y.verdict] ?? 3) || idNumber(x.id) - idNumber(y.id));
  const lines = [
    `# Verification: ${clean(a.title) || "untitled"}`, "",
    "## Summary",
    ...Object.entries(a.meta).map(([k, v]) => `- ${clean(k)}: ${clean(v)}`),
    `- Criteria: ${count("met")} met, ${count("not met")} not met, ${count("not verifiable")} not verifiable`, "",
    "## Criteria",
    ...ordered.map((c) => `- **${c.id}** — ${c.verdict} — ${clean(c.text)}${c.evidence.length ? ` — evidence: ${c.evidence.map((e) => `\`${e}\``).join(", ")}` : ""}`), "",
    "## Manual steps",
    ...(a.steps.length ? a.steps.map((s) => `- H${s.n} — ${clean(s.reason)} — done ${s.done_at} by developer${s.note ? ` — note: ${clean(s.note)}` : ""}`) : ["- none"]), "",
    "## Defects found",
    ...(a.defects.length ? a.defects.map((d) => `- ${clean(d)}`) : ["- none"]), "",
  ];
  return lines.join("\n");
}

export function checkVerification(md: string, criteria: string[], evidenceRoot: string, steps: Handover[]): { ok: boolean; problems: string[]; rebuilt?: string } {
  const expected = criteria.map((c) => /^(AC\d+)/i.exec(c.trim())?.[1].toUpperCase()).filter((id): id is string => !!id);
  const parsed = parseVerification(md);
  const problems: string[] = [];
  const seen = new Map<string, number>();
  for (const c of parsed.criteria) seen.set(c.id, (seen.get(c.id) ?? 0) + 1);
  const missing = expected.filter((id) => !seen.has(id));
  const duplicate = [...seen].filter(([, n]) => n > 1).map(([id]) => id);
  const unknown = [...seen.keys()].filter((id) => !expected.includes(id));
  if (missing.length) problems.push(`missing verdict for ${missing.join(", ")}`);
  if (duplicate.length) problems.push(`duplicate verdict for ${duplicate.join(", ")}`);
  if (unknown.length) problems.push(`unknown criterion ${unknown.join(", ")}`);
  for (const c of parsed.criteria) {
    if (!VERDICTS.includes(c.verdict)) { problems.push(`${c.id}: verdict must be exactly met, not met or not verifiable (got "${clean(c.verdict)}")`); continue; }
    if (c.verdict === "not verifiable" && !clean(c.text)) problems.push(`${c.id}: not verifiable needs a one-line reason`);
    if (c.verdict !== "not verifiable" && !c.evidence.length) problems.push(`${c.id}: ${c.verdict} needs at least one evidence path`);
    for (const e of c.evidence) {
      const p = evidenceProblem(evidenceRoot, c.id, e);
      if (p) problems.push(p);
    }
  }
  const open = steps.filter((s) => s.outcome === "open");
  if (open.length) problems.push(`handover H${open.map((s) => s.n).join(", H")} is still open`);
  if (problems.length) return { ok: false, problems };
  const manual: ManualStep[] = steps
    .filter((s) => s.outcome === "done")
    .map((s) => ({ n: s.n, reason: s.reason, done_at: s.done_at ?? s.requested_at, note: s.note }));
  const rebuilt = renderVerification({
    title: parsed.title,
    meta: {},
    criteria: parsed.criteria.map((c) => ({ ...c, evidence: c.evidence.map((e) => resolve(evidenceRoot, e)) })),
    steps: manual,
    defects: parsed.defects,
  });
  return { ok: true, problems: [], rebuilt };
}
