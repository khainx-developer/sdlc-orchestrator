import { existsSync, readFileSync, statSync } from "node:fs";
import { relative } from "node:path";
import { repoInstructionFiles } from "../../../shared/repo-files.js";
import { listKnowledgeDocuments, readKnowledgeDocument } from "../stores/knowledge-storage.js";
import { listNotes } from "../stores/learnings.js";
import { attempt } from "../../../shared/attempt.js";

export type Layer = "repo_instruction" | "knowledge" | "learning";
export const RANK: Record<Layer, number> = { repo_instruction: 3, knowledge: 2, learning: 1 };

export const DUPLICATE = 0.75;
export const SIMILAR = 0.6;
const MIN_WORDS = 4;
const MAX_STATEMENTS = 1500;
const MAX_FILE_BYTES = 200 * 1024;
const MAX_RESULTS = 50;

export const wordSet = (s: string) => new Set(s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2));

export function sim(x: Set<string>, y: Set<string>): number {
  if (x.size < 3 || y.size < 3) return 0;
  let both = 0;
  for (const w of x) if (y.has(w)) both++;
  const jaccard = both / (x.size + y.size - both);
  const small = Math.min(x.size, y.size);
  return small >= 5 ? Math.max(jaccard, both / small) : jaccard;
}

export interface Statement { layer: Layer; ref: string; text: string; set: Set<string> }

const clean = (line: string) =>
  line.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "").replace(/\*\*|__|`/g, "").replace(/\s+/g, " ").trim();
const CITATION = /`?[\w./\\-]+\.\w+:\d+(?:-\d+)?`?/g;

function statementsOf(body: string, layer: Layer, refOf: (line: number) => string, onlyBullets: boolean): Statement[] {
  const out: Statement[] = [];
  let fence = false, front = false;
  const lines = body.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    if (i === 0 && raw.trim() === "---") { front = true; continue; }
    if (front) { if (raw.trim() === "---") front = false; continue; }
    if (/^\s*(```|~~~)/.test(raw)) { fence = !fence; continue; }
    if (fence || /^\s*(#|\|?\s*[-:]+\s*\|)/.test(raw)) continue;
    if (onlyBullets && !/^\s*(?:[-*+]|\d+[.)])\s+/.test(raw)) continue;
    const text = clean(raw.replace(CITATION, ""));
    const set = wordSet(text);
    if (set.size < MIN_WORDS) continue;
    out.push({ layer, ref: refOf(i + 1), text, set });
  }
  return out;
}

export function repoStatements(root: string): Statement[] {
  const out: Statement[] = [];
  for (const f of repoInstructionFiles(root)) {
    attempt(() => {
      if (!existsSync(f) || statSync(f).size > MAX_FILE_BYTES) return;
      const rel = relative(root, f).split("\\").join("/");
      out.push(...statementsOf(readFileSync(f, "utf8"), "repo_instruction", (n) => `${rel}:${n}`, false));
    });
    if (out.length >= MAX_STATEMENTS) break;
  }
  return out.slice(0, MAX_STATEMENTS);
}

export function knowledgeStatements(root: string): Statement[] {
  const out: Statement[] = [];
  let docs: { path: string }[] = [];
  try { docs = listKnowledgeDocuments(root).documents; } catch { return []; }
  for (const d of docs) {
    if (d.path.startsWith(".meta/") || d.path.split("/").pop()!.startsWith("_")) continue;
    attempt(() => out.push(...statementsOf(readKnowledgeDocument(root, d.path).content, "knowledge", (n) => `${d.path}:${n}`, true)));
    if (out.length >= MAX_STATEMENTS) break;
  }
  return out.slice(0, MAX_STATEMENTS);
}

export function learningStatements(root: string): Statement[] {
  return listNotes(root).map((line, i) => {
    const text = line.replace(/^- \[[^\]]*\]\s*/, "");
    return { layer: "learning" as const, ref: `${i + 1}`, text, set: wordSet(text) };
  });
}

export function bestMatch(s: Set<string>, pool: Statement[], min = SIMILAR): { statement: Statement; score: number } | null {
  let best: { statement: Statement; score: number } | null = null;
  for (const p of pool) {
    const score = sim(s, p.set);
    if (score >= min && (!best || score > best.score)) best = { statement: p, score };
  }
  return best;
}

export interface Overlap {
  keep: { layer: Layer; ref: string; text: string };
  drop: { layer: Layer; ref: string; text: string };
  score: number;
}

const view = (s: Statement) => ({ layer: s.layer, ref: s.ref, text: s.text.slice(0, 240) });

export interface PageDuplicate {
  pages: [string, string];
  score: number;
  shared_lines: string[];
}

const HEADER_LINE = /^(type|summary|applies to|status|source)\s*:/i;
const MIN_SHARED_LINE = 30;
const MAX_SHARED_SHOWN = 5;

const normalizedLines = (body: string): string[] =>
  body.split(/\r?\n/)
    .filter((l) => !/^\s*(#|```|~~~|\|?\s*[-:]+\s*\|)/.test(l) && !HEADER_LINE.test(l.trim()))
    .map((l) => clean(l.replace(CITATION, "")).toLowerCase())
    .filter((l) => l.length >= MIN_SHARED_LINE);

export function findDuplicatePages(root: string): PageDuplicate[] {
  let docs: { path: string }[] = [];
  try { docs = listKnowledgeDocuments(root).documents; } catch { return []; }
  const pages = docs
    .filter((d) => !d.path.startsWith(".meta/") && !d.path.split("/").pop()!.startsWith("_"))
    .flatMap((d) => {
      try {
        const body = readKnowledgeDocument(root, d.path).content;
        return [{ path: d.path, words: wordSet(body), lines: new Set(normalizedLines(body)) }];
      } catch { return []; }
    });
  const found: PageDuplicate[] = [];
  for (let i = 0; i < pages.length; i++) {
    for (let j = i + 1; j < pages.length; j++) {
      const a = pages[i]!, b = pages[j]!;
      const shared = [...a.lines].filter((l) => b.lines.has(l));
      const smallest = Math.min(a.lines.size, b.lines.size);
      const lineScore = smallest ? shared.length / smallest : 0;
      const score = Math.max(sim(a.words, b.words), lineScore);
      if (score >= SIMILAR || (shared.length > 0 && lineScore >= 0.3)) {
        found.push({ pages: [a.path, b.path], score: +score.toFixed(2), shared_lines: shared.slice(0, MAX_SHARED_SHOWN).map((l) => l.slice(0, 240)) });
      }
    }
  }
  return found.sort((x, y) => y.score - x.score).slice(0, MAX_RESULTS);
}

export function findOverlaps(root: string): { counts: Record<Layer, number>; overlaps: Overlap[]; duplicate_pages: PageDuplicate[]; truncated: boolean } {
  const repo = repoStatements(root), pages = knowledgeStatements(root), notes = learningStatements(root);
  const found: Overlap[] = [];
  const add = (keep: Statement, drop: Statement, score: number) => found.push({ keep: view(keep), drop: view(drop), score: +score.toFixed(2) });

  for (const n of notes) {
    const hit = bestMatch(n.set, repo, DUPLICATE) ?? bestMatch(n.set, pages, DUPLICATE) ?? bestMatch(n.set, notes.filter((o) => o !== n && +o.ref < +n.ref), DUPLICATE);
    if (hit) add(hit.statement, n, hit.score);
  }
  for (const k of pages) {
    const hit = bestMatch(k.set, repo, DUPLICATE);
    if (hit) { add(hit.statement, k, hit.score); continue; }
    const earlier = pages.filter((o) => o !== k && o.ref.replace(/:\d+$/, "") < k.ref.replace(/:\d+$/, ""));
    const twin = bestMatch(k.set, earlier, DUPLICATE);
    if (twin) add(twin.statement, k, twin.score);
  }
  found.sort((a, b) => b.score - a.score);
  return {
    counts: { repo_instruction: repo.length, knowledge: pages.length, learning: notes.length },
    overlaps: found.slice(0, MAX_RESULTS),
    duplicate_pages: findDuplicatePages(root),
    truncated: found.length > MAX_RESULTS,
  };
}
