import { basename, normalize } from "node:path";
import { listKnowledgeDocuments, readKnowledgeDocument, writeKnowledgeDocument } from "./storage.js";
import { parseHeader, checkFreshness } from "./freshness.js";

/** The generated overview page. It sits in the knowledge store like any page, and its name starts with `_` so tools skip it. */
export const INDEX_PATH = "_index.md";
export const isGenerated = (path: string) => path.split("/").pop()!.startsWith("_");

const projectName = (projectRoot: string) => basename(normalize(projectRoot).replace(/[\/]+$/, "")) || "project";
const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();

/** The text of the generated overview page: one row per page, so a person or search can find the right one. */
export function buildIndexPage(projectRoot: string): string {
  const project = projectName(projectRoot);
  const rows = listKnowledgeDocuments(projectRoot).documents
    .filter((d) => !isGenerated(d.path))
    .map((d) => {
      const md = readKnowledgeDocument(projectRoot, d.path).content;
      const h = parseHeader(md);
      const title = h.title || d.path.replace(/\.md$/i, "");
      return `| ${cell(title)} | ${cell(h.type ?? "")} | ${cell(h.summary ?? "")} | ${cell(h.applies_to.join(", "))} | ${d.updatedAt.slice(0, 10)} | ${checkFreshness(projectRoot, md, d.updatedAt).state} | ${cell(h.status ?? "")} |`;
    });
  return [
    `# Knowledge index`,
    ``,
    `Type: overview`,
    `Summary: The knowledge pages for ${project}, with what each covers and how current it is. Start here.`,
    `Applies to: all`,
    `Status: draft`,
    ``,
    `This page is generated from the pages in the knowledge store. Do not edit it: the next regeneration overwrites it.`,
    ``,
    `| Page | Type | Summary | Applies to | Saved | Freshness | Status |`,
    `|---|---|---|---|---|---|---|`,
    ...(rows.length ? rows : ["| (no pages yet) | | | | | | |"]),
    ``,
    `Saved is the date the page was last saved. Freshness compares each page with the code it cites since that date: fresh, shifted (the cited file changed elsewhere), stale (cited lines changed), broken (a cited file is gone), unknown (no commit older than the page, or not a git repository).`,
    ``,
  ].join("\n");
}

/** Regenerates the index page in the store (the one page that is overwritten without asking, because it is generated). */
export function writeIndexPage(projectRoot: string): { path: string; content: string } {
  const content = buildIndexPage(projectRoot);
  writeKnowledgeDocument(projectRoot, INDEX_PATH, content, true);
  return { path: INDEX_PATH, content };
}
