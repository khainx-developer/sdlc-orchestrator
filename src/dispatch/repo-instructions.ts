import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join, relative } from "node:path";
import { loadConfig } from "../config/config.js";
import { PLATFORMS } from "./platforms.js";

/** Default cap, in characters, on what is injected from a repo's own instruction files (override with repo_instructions_max_chars). */
export const MAX_REPO_INSTRUCTION_CHARS = 12_000;
/** Longest index of agent and skill files; the rest is dropped with a note. */
const MAX_INDEX_ENTRIES = 60;

function filesIn(dir: string, pick: (name: string) => boolean, depth = 1): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name);
    let st; try { st = statSync(p); } catch { continue; }
    if (st.isDirectory()) { if (depth > 0) out.push(...filesIn(p, pick, depth - 1)); }
    else if (pick(name)) out.push(p);
  }
  return out;
}

/** Does this platform's CLI load a repo's instructions, rules, agents and skills by itself? Then we leave that to it. */
export function loadsItself(platform: string | undefined): boolean {
  if (!platform) return false;
  return loadConfig().platforms[platform]?.loads_repo_instructions ?? PLATFORMS[platform]?.loadsRepoInstructions ?? false;
}

/** Files whose full text is injected (general instructions). */
function inlineFiles(root: string): string[] {
  return [
    join(root, "CLAUDE.md"),
    join(root, "AGENTS.md"),
    join(root, "agent.md"),
    join(root, ".github", "AGENTS.md"),
    join(root, ".github", "copilot-instructions.md"),
    ...filesIn(join(root, ".cursor", "rules"), (n) => /\.(md|mdc)$/i.test(n), 0),
  ].filter((f) => existsSync(f));
}

/** Agent and skill files: only listed (name and description), because most are irrelevant to any one task. The session opens the ones it needs. */
function indexedFiles(root: string): string[] {
  return [
    ...filesIn(join(root, ".github", "instructions"), (n) => /\.instructions\.md$/i.test(n), 0),
    ...filesIn(join(root, ".github", "agents"), (n) => /\.md$/i.test(n), 0),
    ...filesIn(join(root, ".github", "skills"), (n) => /^SKILL\.md$/i.test(n), 1),
    ...filesIn(join(root, ".claude", "rules"), (n) => /\.md$/i.test(n), 0),
    ...filesIn(join(root, ".claude", "skills"), (n) => /^SKILL\.md$/i.test(n), 1),
  ];
}

/** All the instruction files of a repo, as before (inline ones first). */
export function repoInstructionFiles(root: string): string[] {
  return [...inlineFiles(root), ...indexedFiles(root)];
}

/** A one-line description: the frontmatter `description`, else the first line of prose. */
export function describeFile(body: string): string {
  const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(body);
  const d = fm && /^description:\s*(?:["']?)(.+?)(?:["']?)\s*$/im.exec(fm[1]);
  let text = d && d[1] && !/^[>|][-+]?$/.test(d[1]) ? d[1] : "";
  // a folded or literal block (`description: >-` and indented lines): join the indented lines
  if (!text && fm && d && /^[>|][-+]?$/.test(d[1])) {
    const lines = fm[1].split(/\r?\n/);
    const at = lines.findIndex((l) => /^description:/i.test(l));
    const block: string[] = [];
    for (const l of lines.slice(at + 1)) { if (/^\s+\S/.test(l)) block.push(l.trim()); else if (l.trim()) break; }
    text = block.join(" ");
  }
  if (!text) {
    const rest = fm ? body.slice(fm[0].length) : body;
    const clean = (l: string) => l.trim().replace(/^[-*>]+\s*/, "").replace(/\*\*/g, "").trim();
    text = rest.split(/\r?\n/).map(clean).find((l) => l && !/^(#|---|name:|title:|description:)/i.test(l) && !/^use when:?$/i.test(l)) ?? "";
  }
  return text.replace(/\s+/g, " ").slice(0, 160);
}

/**
 * Labelled instruction text (capped), or null if there is none. `repos` defaults to [root]; for a workspace pass its
 * child repos so they share ONE size budget and are labelled by their path under `root`. With a `platform`
 * whose CLI loads repo instructions itself (copilot, claude, cursor) running in the repo itself, nothing is injected: its CLI loads instructions and skills its own way. Agent and skill files appear as an index, not in full.
 */
export function repoInstructionsText(root: string, max = MAX_REPO_INSTRUCTION_CHARS, repos: string[] = [root], platform?: string): string | null {
  const label = (f: string) => relative(root, f).split("\\").join("/");
  // The platform CLI only loads files of the folder it runs in. A workspace session runs at its root, so the children's files are not native to it.
  const own = repos.length === 1 && repos[0] === root;
  if (own && loadsItself(platform)) return null;
  const inline = repos.flatMap(inlineFiles);
  const indexed = repos.flatMap(indexedFiles);
  let used = 0;
  const parts: string[] = [];
  const skipped: string[] = [];
  for (const f of inline) {
    let body = readFileSync(f, "utf8").trim();
    if (!body) continue;
    if (used + body.length > max) {
      const room = max - used;
      if (room < 500) { skipped.push(label(f)); continue; }
      body = body.slice(0, room) + "\n[truncated]";
    }
    used += body.length;
    parts.push(`--- ${label(f)} ---\n${body}`);
  }
  if (skipped.length) parts.push(`(not included, size cap reached: ${skipped.join(", ")})`);
  const entries: string[] = [];
  for (const f of indexed.slice(0, MAX_INDEX_ENTRIES)) {
    let body = ""; try { body = readFileSync(f, "utf8"); } catch { continue; }
    if (!body.trim()) continue;
    const d = describeFile(body);
    const scope = /^applyTo:\s*["']?(.+?)["']?\s*$/im.exec(body)?.[1];
    entries.push(`- ${label(f)}${scope ? ` (applies to ${scope})` : ""}${d ? `: ${d}` : ""}`);
  }
  if (indexed.length > MAX_INDEX_ENTRIES) entries.push(`- (${indexed.length - MAX_INDEX_ENTRIES} more files not listed)`);
  if (entries.length) parts.push(`--- agent and skill files in this repo (not included; open one with your read tool when it applies) ---\n${entries.join("\n")}`);
  return parts.length ? parts.join("\n\n") : null;
}
