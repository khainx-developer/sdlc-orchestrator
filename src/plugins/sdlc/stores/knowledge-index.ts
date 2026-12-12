import { listKnowledgeDocuments, readKnowledgeDocument, knowledgeDirectory } from "./knowledge-storage.js";
import { parseHeader } from "../../../shared/knowledge-freshness.js";

export const MAX_KNOWLEDGE_INDEX_CHARS = 3_000;

const norm = (p: string) => p.split("\\").join("/").replace(/^\.\//, "").replace(/\/+$/, "");
function overlaps(applies: string[], files: string[]): boolean {
  return applies.some((a) => {
    const x = norm(a);
    return !!x && files.some((f) => { const y = norm(f); return y === x || y.startsWith(x + "/") || x.startsWith(y + "/"); });
  });
}

export interface KnowledgeIndex {
  text: string;
  dir: string;
  listed: number;
  omitted: number;
}

export function knowledgeIndex(projectRoot: string, taskFiles: string[] = [], max = MAX_KNOWLEDGE_INDEX_CHARS): KnowledgeIndex | null {
  let docs: { root: string; documents: { path: string; updatedAt: string }[] };
  try { docs = listKnowledgeDocuments(projectRoot); } catch { return null; }
  const pages: { path: string; line: string; rel: boolean }[] = [];
  for (const d of docs.documents as { path: string; updatedAt: string }[]) {
    if (d.path.startsWith(".meta/") || d.path.split("/").pop()!.startsWith("_")) continue; // the generated index page is not a source of facts
    let md = ""; try { md = readKnowledgeDocument(projectRoot, d.path).content; } catch { continue; }
    const h = parseHeader(md);
    const summary = (h.summary ?? "").replace(/\s+/g, " ").slice(0, 200);
    const meta = [h.type, h.applies_to.length ? `applies to ${h.applies_to.join(", ")}` : "", `saved ${d.updatedAt.slice(0, 10)}`].filter(Boolean).join("; ");
    pages.push({ path: d.path, line: `- ${d.path} (${meta})${summary ? `: ${summary}` : h.title ? `: ${h.title}` : ""}`, rel: overlaps(h.applies_to, taskFiles) });
  }
  if (!pages.length) return null;
  pages.sort((a, b) => Number(b.rel) - Number(a.rel) || a.path.localeCompare(b.path));
  const dir = knowledgeDirectory(projectRoot);
  const head = `Folder: ${dir} (read-only; open a page with your read tool when it fits your task)`;
  const lines: string[] = [];
  let used = head.length;
  for (const p of pages) {
    if (used + p.line.length + 1 > max) break;
    lines.push(p.line); used += p.line.length + 1;
  }
  const omitted = pages.length - lines.length;
  if (!lines.length) return null;
  return { text: [head, ...lines, omitted ? `- (${omitted} more pages not listed; list the folder to see them)` : ""].filter(Boolean).join("\n"), dir, listed: lines.length, omitted };
}
