import { readdirSync, statSync, existsSync } from "node:fs";
import { join } from "node:path";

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

export function inlineFiles(root: string): string[] {
  return [
    join(root, "CLAUDE.md"),
    join(root, "AGENTS.md"),
    join(root, "agent.md"),
    join(root, ".github", "AGENTS.md"),
    join(root, ".github", "copilot-instructions.md"),
    ...filesIn(join(root, ".cursor", "rules"), (n) => /\.(md|mdc)$/i.test(n), 0),
  ].filter((f) => existsSync(f));
}

export function indexedFiles(root: string): string[] {
  return [
    ...filesIn(join(root, ".github", "instructions"), (n) => /\.instructions\.md$/i.test(n), 0),
    ...filesIn(join(root, ".github", "agents"), (n) => /\.md$/i.test(n), 0),
    ...filesIn(join(root, ".github", "skills"), (n) => /^SKILL\.md$/i.test(n), 1),
    ...filesIn(join(root, ".claude", "rules"), (n) => /\.md$/i.test(n), 0),
    ...filesIn(join(root, ".claude", "skills"), (n) => /^SKILL\.md$/i.test(n), 1),
  ];
}

export function repoInstructionFiles(root: string): string[] {
  return [...inlineFiles(root), ...indexedFiles(root)];
}
