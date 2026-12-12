import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "sdlc-ov-"));
process.env.SDLC_DATA_DIR = dir;
process.env.SDLC_CONFIG = join(dir, "config.json");
writeFileSync(process.env.SDLC_CONFIG, JSON.stringify({ default_platform: "x" }));

const { findOverlaps, sim, wordSet } = await import("../plugins/sdlc/workflow/overlaps.js");
const { writeKnowledgeDocument } = await import("../plugins/sdlc/stores/knowledge-storage.js");
const L = await import("../plugins/sdlc/stores/learnings.js");

const repo = join(dir, "shop");
mkdirSync(repo, { recursive: true });
writeFileSync(join(repo, "CLAUDE.md"), [
  "# Shop",
  "## Rules",
  "- Run the integration tests with the docker compose stack running first.",
  "- Never call the payment gateway directly; go through the PaymentService.",
  "```",
  "- Ignore this line inside a fenced block about unrelated things entirely",
  "```",
  "",
].join("\n"));

const page = (title: string, bullets: string[]) =>
  `# ${title}\n\nType: domain-rules\nSummary: ${title}.\nApplies to: src/\nStatus: draft\n\n## Rules\n${bullets.map((b) => `- ${b}`).join("\n")}\n`;

test("sim: containment of a short statement in a longer one counts, tiny or unrelated ones do not", () => {
  const a = wordSet("Integration tests need the docker compose stack running first");
  const b = wordSet("Run the integration tests with the docker compose stack running first, then the unit tests");
  assert.ok(sim(a, b) >= 0.75);
  assert.equal(sim(wordSet("use tabs"), wordSet("use tabs everywhere")), 0, "too short to compare");
  assert.ok(sim(wordSet("Deploys go out on Thursday evenings only"), b) < 0.3);
});

test("duplicates are found across layers; the stronger copy is kept, the weaker is the drop", () => {
  L.writeLearning("Integration tests need the docker compose stack running first", repo);
  L.writeLearning("Orders over 500 euro need manual fraud review before shipping", repo);
  L.writeLearning("Orders above 500 euro need a manual fraud review before shipping", repo);
  writeKnowledgeDocument(repo, "orders.md", page("Orders", ["Refunds are issued per line item and never per whole order `src/order.ts:7`"]));
  writeKnowledgeDocument(repo, "payments.md", page("Payments", [
    "Never call the payment gateway directly, go through the PaymentService `src/pay.ts:10`",
    "Refunds are issued per line item, never per whole order `src/refund.ts:5`",
  ]));
  const r = findOverlaps(repo);
  assert.deepEqual(r.counts, { repo_instruction: 2, knowledge: 3, learning: 3 });
  const pairs = r.overlaps.map((o) => `${o.keep.layer}:${o.keep.ref} > ${o.drop.layer}:${o.drop.ref}`);
  assert.ok(pairs.includes("repo_instruction:CLAUDE.md:3 > learning:1"), "a learning repeats the repo file");
  assert.ok(pairs.includes("repo_instruction:CLAUDE.md:4 > knowledge:payments.md:9"), "a knowledge bullet repeats the repo file");
  assert.ok(pairs.includes("learning:2 > learning:3"), "the older note is kept");
  assert.ok(pairs.includes("knowledge:orders.md:9 > knowledge:payments.md:10"), "the same bullet on two pages: the first page is kept");
  assert.ok(!r.overlaps.some((o) => o.drop.text.includes("Ignore this line")), "fenced code is not a statement");
  assert.ok(r.overlaps.every((o) => o.score >= 0.75));
});

test("a repo with nothing to compare reports nothing", () => {
  const empty = join(dir, "empty");
  mkdirSync(empty);
  assert.deepEqual(findOverlaps(empty), { counts: { repo_instruction: 0, knowledge: 0, learning: 0 }, overlaps: [], duplicate_pages: [], truncated: false });
});

test("two pages that share a command or most of their words are reported as duplicate pages", () => {
  const cmd = "msbuild /p:VSToolsPath=C:/vs/tools /t:Test --filter FocusedSuite";
  const howTo = (title: string, extra: string) =>
    `# ${title}\n\nType: how-to\nSummary: ${title}.\nApplies to: tests/\nStatus: draft\n\n## Steps\n\`\`\`\n${cmd}\n\`\`\`\n${extra}\n`;
  writeKnowledgeDocument(repo, "how-to/testing.md", howTo("Focused tests in worktrees", "Open the worktree folder first."));
  writeKnowledgeDocument(repo, "how-to/affected.md", howTo("Running affected suites", "Pick the suites that cover the changed files."));
  const r = findOverlaps(repo);
  const hit = r.duplicate_pages.find((d) => d.pages.includes("how-to/testing.md") && d.pages.includes("how-to/affected.md"));
  assert.ok(hit, "same command in a code block");
  assert.ok(hit!.shared_lines.some((l) => l.includes("vstoolspath")));
  assert.ok(!r.duplicate_pages.some((d) => d.pages.includes("orders.md") && d.pages.includes("how-to/testing.md")), "unrelated pages are not flagged");
});
