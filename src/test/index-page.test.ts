import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dataRoot = mkdtempSync(join(tmpdir(), "sdlc-index-page-"));
process.env.SDLC_DATA_DIR = dataRoot;
process.env.SDLC_CONFIG = join(dataRoot, "config.json");

const { writeKnowledgeDocument } = await import("../plugins/sdlc/stores/knowledge-storage.js");
const { buildIndexPage, writeIndexPage, INDEX_PATH } = await import("../plugins/sdlc/knowledge/index-page.js");
const { knowledgeIndex } = await import("../plugins/sdlc/stores/knowledge-index.js");

const repo = join(dataRoot, "Shop API");
mkdirSync(repo, { recursive: true });

const page = (title: string, type: string, summary: string) =>
  `# ${title}\n\nType: ${type}\nSummary: ${summary}\nApplies to: src/\nStatus: draft\n\n## Rules\n- a fact\n`;

test("the index page lists every page with its summary, escapes table characters, and never lists itself", () => {
  writeKnowledgeDocument(repo, "orders.md", page("Orders", "domain-rules", "Order rules."));
  writeKnowledgeDocument(repo, "pipes.md", page("Pipes", "how-to", "Use a | b | c."));
  const { path, content } = writeIndexPage(repo);
  assert.equal(path, INDEX_PATH);
  assert.ok(content.startsWith("# Knowledge index"));
  assert.ok(content.includes("| Orders | domain-rules | Order rules. |"));
  assert.ok(content.includes("Use a \\| b \\| c."));
  assert.ok(content.includes("Do not edit it"));
  assert.ok(!content.includes("| Knowledge index |"), "does not list itself");
  assert.equal(buildIndexPage(repo), content, "regenerating with the index present gives the same text");
});

test("the generated index is not in the workers' knowledge index", () => {
  writeIndexPage(repo);
  assert.ok(!knowledgeIndex(repo)!.text.includes("_index.md"));
});
