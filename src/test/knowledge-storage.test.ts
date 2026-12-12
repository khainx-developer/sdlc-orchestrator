import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  deleteKnowledgeDocument,
  listKnowledgeDocuments,
  readKnowledgeDocument,
  readProjectSourceFiles,
  writeKnowledgeDocument,
} from "../plugins/sdlc/stores/knowledge-storage.js";

const dataRoot = mkdtempSync(join(tmpdir(), "sdlc-knowledge-storage-"));
process.env.SDLC_DATA_DIR = dataRoot;

const repo = join(dataRoot, "manual-doc-repo");
mkdirSync(join(repo, "docs"), { recursive: true });
mkdirSync(join(repo, "src"), { recursive: true });
writeFileSync(join(repo, "docs", "overview.md"), "# Project overview\nSafe context.\n");
writeFileSync(join(repo, "src", "feature.ts"), "export const feature = true;\n// password = \"sensitive-value-123\";\n");
writeFileSync(join(repo, ".env"), "SECRET=not-for-reading\n");
const git = (...args: string[]) => execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd: repo, stdio: "ignore" });
git("init", "-q");
git("add", "-A");
git("commit", "-qm", "initial");

test("knowledge docs are scoped, Markdown-only, and require approval to overwrite", () => {
  const first = writeKnowledgeDocument(repo, "architecture/overview.md", "# Architecture\nThe API uses the core module.\n");
  assert.equal(first.path, "architecture/overview.md");
  assert.match(readKnowledgeDocument(repo, first.path).content, /The API uses the core module/);
  assert.deepEqual(listKnowledgeDocuments(repo).documents.map((document) => document.path), ["architecture/overview.md"]);
  assert.throws(() => writeKnowledgeDocument(repo, first.path, "# Replacement"), /overwrite=true/);
  writeKnowledgeDocument(repo, first.path, "# Replacement", true);
  assert.match(readKnowledgeDocument(repo, first.path).content, /# Replacement/);
  assert.throws(() => readKnowledgeDocument(repo, "../outside.md"), /traversal/);
  assert.throws(() => writeKnowledgeDocument(repo, "notes.txt", "text"), /Markdown/);
  assert.equal(execFileSync("git", ["status", "--porcelain"], { cwd: repo }).toString(), "");
});

test("a knowledge document can be deleted, only inside the store", () => {
  writeKnowledgeDocument(repo, "how-to/duplicate.md", "# Duplicate\nSteps.\n");
  assert.deepEqual(deleteKnowledgeDocument(repo, "how-to/duplicate.md"), { path: "how-to/duplicate.md", deleted: true });
  assert.ok(!listKnowledgeDocuments(repo).documents.some((document) => document.path === "how-to/duplicate.md"));
  assert.throws(() => deleteKnowledgeDocument(repo, "how-to/duplicate.md"), /does not exist/);
  assert.throws(() => deleteKnowledgeDocument(repo, "../outside.md"), /traversal/);
  assert.throws(() => deleteKnowledgeDocument(repo, "src/feature.ts"), /Markdown/);
});

test("source reads are limited to exact named files and redact secret-like values", () => {
  const result = readProjectSourceFiles(repo, ["src/feature.ts"]);
  assert.equal(result.files.length, 1);
  assert.match(result.files[0]!.content, /^1: export const feature/m);
  assert.doesNotMatch(result.files[0]!.content, /sensitive-value-123/);
  assert.match(result.files[0]!.content, /\[REDACTED:assigned-secret\]/);
  assert.throws(() => readProjectSourceFiles(repo, ["src"]), /not a file/);
  assert.throws(() => readProjectSourceFiles(repo, ["../outside.ts"]), /traversal/);
  assert.throws(() => readProjectSourceFiles(repo, ["src/*.ts"]), /exactly/);
  assert.throws(() => readProjectSourceFiles(repo, [".env"]), /not allowed/);
});
