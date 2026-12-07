/**
 * Where the three memory layers say the same thing.
 *
 * Authority, strongest first: the repo's own instruction files (committed, shared with the team), then knowledge pages (local),
 * then learnings (local). When a statement appears in a stronger layer, the weaker copy is redundant and a candidate for removal.
 * This is a word-overlap heuristic: no model call, no index. It finds likely duplicates; the agent reads both sides before it
 * proposes anything, and the human decides.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { relative } from "node:path";
import { repoInstructionFiles } from "../dispatch/repo-instructions.js";
import { listKnowledgeDocuments, readKnowledgeDocument } from "../knowledge/storage.js";
import { listNotes } from "../stores/learnings.js";

export type Layer = "repo_instruction" | "knowledge" | "learning";
/** Strongest first. */
export const RANK: Record<Layer, number> = { repo_instruction: 3, knowledge: 2, learning: 1 };

/** At or above this a statement is reported as the same thing; between SIMILAR and this it is only "similar". */
export const DUPLICATE = 0.75;
export const SIMILAR = 0.6;
const MIN_WORDS = 4;
const MAX_STATEMENTS = 1500;
const MAX_FILE_BYTES = 200 * 1024;
const MAX_RESULTS = 50;

export const wordSet = (s: string) => new Set(s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2));

/** How much of the smaller statement is in the larger one, or plain Jaccard when either is too short to trust containment. 0 when too short to compare. */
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

/** Every statement in the repo's instruction files (CLAUDE.md, AGENTS.md, .github/*, .claude/*, .cursor/rules). */
export function repoStatements(root: string): Statement[] {
  const out: Statement[] = [];
  for (const f of repoInstructionFiles(root)) {
    try {
      if (!existsSync(f) || statSync(f).size > MAX_FILE_BYTES) continue;
      const rel = relative(root, f).split("\\").join("/");
      out.push(...statementsOf(readFileSync(f, "utf8"), "repo_instruction", (n) => `${rel}:${n}`, false));
    } catch { /* unreadable file: skip */ }
    if (out.length >= MAX_STATEMENTS) break;
  }
  return out.slice(0, MAX_STATEMENTS);
}

/** The bullet statements of the project's knowledge pages (the generated index page is not a source). */
export function knowledgeStatements(root: string): Statement[] {
  const out: Statement[] = [];
  let docs: { path: string }[] = [];
  try { docs = listKnowledgeDocuments(root).documents; } catch { return []; }
  for (const d of docs) {
    if (d.path.startsWith(".meta/") || d.path.split("/").pop()!.startsWith("_")) continue;
    try { out.push(...statementsOf(readKnowledgeDocument(root, d.path).content, "knowledge", (n) => `${d.path}:${n}`, true)); } catch { /* skip */ }
    if (out.length >= MAX_STATEMENTS) break;
  }
  return out.slice(0, MAX_STATEMENTS);
}

/** This repo's own learnings, numbered as `read_learnings` numbers them (1-based). Global and workspace notes are not this repo's to prune. */
export function learningStatements(root: string): Statement[] {
  return listNotes(root).map((line, i) => {
    const text = line.replace(/^- \[[^\]]*\]\s*/, "");
    return { layer: "learning" as const, ref: `${i + 1}`, text, set: wordSet(text) };
  });
}

/** Best match for `s` among `pool`, or null below `min`. */
export function bestMatch(s: Set<string>, pool: Statement[], min = SIMILAR): { statement: Statement; score: number } | null {
  let best: { statement: Statement; score: number } | null = null;
  for (const p of pool) {
    const score = sim(s, p.set);
    if (score >= min && (!best || score > best.score)) best = { statement: p, score };
  }
  return best;
}

export interface Overlap {
  /** the stronger copy: stays */
  keep: { layer: Layer; ref: string; text: string };
  /** the weaker copy: a candidate for removal */
  drop: { layer: Layer; ref: string; text: string };
  score: number;
}

const view = (s: Statement) => ({ layer: s.layer, ref: s.ref, text: s.text.slice(0, 240) });

/**
 * Likely duplicates across and within the layers, strongest copy first. Each weaker statement is reported once, against its
 * strongest match. Pairs inside one layer keep the earlier one (older note, first page). Capped at 50, best matches first.
 */
export function findOverlaps(root: string): { counts: Record<Layer, number>; overlaps: Overlap[]; truncated: boolean } {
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
    truncated: found.length > MAX_RESULTS,
  };
}
