import { homedir } from "node:os";
import { basename, join } from "node:path";
import { mkdirSync } from "node:fs";
import { createHash } from "node:crypto";

export function dataDir(): string {
  const d = process.env.SDLC_DATA_DIR ?? join(homedir(), ".ai-sdlc-orchestrator");
  mkdirSync(d, { recursive: true });
  return d;
}

export function normRoot(p: string): string {
  let r = p.trim().split("\\").join("/").replace(/\/+$/, "");
  if (/^[a-z]:/.test(r)) r = r[0].toUpperCase() + r.slice(1);
  return r;
}

export function repoKey(root: string): string {
  const n = normRoot(root);
  return `${basename(n).replace(/[^A-Za-z0-9._-]/g, "_")}-${createHash("sha1").update(n.toLowerCase()).digest("hex").slice(0, 8)}`;
}
