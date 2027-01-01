import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Handover } from "../plugins/sdlc/stores/verify-state.js";

const dir = mkdtempSync(join(tmpdir(), "sdlc-vdoc-"));
process.env.SDLC_DATA_DIR = join(dir, "data");
const { checkVerification, parseVerification, renderVerification } = await import("../plugins/sdlc/stores/verification-doc.js");

const root = join(dir, "data", "evidence", "T1", "d_00000001");
mkdirSync(root, { recursive: true });
const shot = (n: string) => { const f = join(root, n); writeFileSync(f, "png"); return f; };
const a = shot("a.png"), b = shot("b.png"), c = shot("c.png");
const outside = join(dir, "outside.png");
writeFileSync(outside, "png");

const CRITERIA = ["AC1: send retries 3 times", "AC2: failure returns false", "AC3: audit row written"];
const doc = (lines: string[], extra = "") => [
  "# Verification: webhook retry", "", "## Summary", "- worker wrote this and it is discarded", "", "## Criteria", ...lines, "", "## Manual steps", "- H9 — invented by the worker", "", "## Defects found", "- the retry button is hidden on small screens", extra,
].join("\n");
const ok = (id: string, v: string, ev: string[]) => `- **${id}** — ${v} — saw it work — evidence: ${ev.map((e) => `\`${e}\``).join(", ")}`;
const full = () => doc([ok("AC1", "met", [a]), ok("AC2", "not met", [b]), `- **AC3** — not verifiable — backend only rule`]);
const handover = (over: Partial<Handover> = {}): Handover => ({ n: 1, reason: "log in with MFA", requested_at: "2026-01-01T10:00:00.000Z", done_at: "2026-01-01T10:05:00.000Z", note: "ok", outcome: "done", ...over });

test("AC10 complete document: ok, with a rebuilt summary of the right counts", () => {
  const r = checkVerification(full(), CRITERIA, root, []);
  assert.equal(r.ok, true, r.problems.join("; "));
  assert.match(r.rebuilt!, /- Criteria: 1 met, 1 not met, 1 not verifiable/);
  assert.match(r.rebuilt!, /^# Verification: webhook retry/);
  assert.match(r.rebuilt!, /the retry button is hidden on small screens/);
});

test("AC10 refusals: missing, duplicate, unknown ids and bad verdicts list every problem", () => {
  const missing = checkVerification(doc([ok("AC1", "met", [a]), ok("AC3", "met", [c])]), CRITERIA, root, []);
  assert.equal(missing.ok, false);
  assert.match(missing.problems.join("\n"), /missing verdict for AC2/);
  const dup = checkVerification(doc([ok("AC1", "met", [a]), ok("AC1", "met", [a]), ok("AC2", "met", [b]), ok("AC3", "met", [c])]), CRITERIA, root, []);
  assert.match(dup.problems.join("\n"), /duplicate verdict for AC1/);
  const unknown = checkVerification(doc([ok("AC1", "met", [a]), ok("AC2", "met", [b]), ok("AC3", "met", [c]), ok("AC9", "met", [a])]), CRITERIA, root, []);
  assert.match(unknown.problems.join("\n"), /unknown criterion AC9/);
  const bad = checkVerification(doc([ok("AC1", "partial", [a]), ok("AC2", "Met", [b]), ok("AC3", "met", [c])]), CRITERIA, root, []);
  assert.equal(bad.ok, false);
  assert.equal(bad.problems.filter((p) => /verdict must be exactly/.test(p)).length, 2);
  assert.equal(bad.rebuilt, undefined);
});

test("reasons and evidence are required and checked", () => {
  const noReason = checkVerification(doc([ok("AC1", "met", [a]), ok("AC2", "met", [b]), "- **AC3** — not verifiable —"]), CRITERIA, root, []);
  assert.match(noReason.problems.join("\n"), /AC3: not verifiable needs a one-line reason/);
  const noEvidence = checkVerification(doc([`- **AC1** — met — fine`, ok("AC2", "met", [b]), ok("AC3", "met", [c])]), CRITERIA, root, []);
  assert.match(noEvidence.problems.join("\n"), /AC1: met needs at least one evidence path/);
  const out = checkVerification(doc([ok("AC1", "met", [outside]), ok("AC2", "met", [b]), ok("AC3", "met", [c])]), CRITERIA, root, []);
  assert.match(out.problems.join("\n"), /AC1: evidence path is outside the evidence folder/);
  const gone = checkVerification(doc([ok("AC1", "met", [join(root, "nope.png")]), ok("AC2", "met", [b]), ok("AC3", "met", [c])]), CRITERIA, root, []);
  assert.match(gone.problems.join("\n"), /AC1: evidence file not found/);
  const dotdot = checkVerification(doc([ok("AC1", "met", [join(root, "..", "..", "..", "..", "outside.png")]), ok("AC2", "met", [b]), ok("AC3", "met", [c])]), CRITERIA, root, []);
  assert.match(dotdot.problems.join("\n"), /outside the evidence folder/);
});

test("a symlink that escapes the evidence folder is refused", { skip: process.platform === "win32" }, () => {
  const link = join(root, "link.png");
  symlinkSync(outside, link);
  const r = checkVerification(doc([ok("AC1", "met", [link]), ok("AC2", "met", [b]), ok("AC3", "met", [c])]), CRITERIA, root, []);
  assert.match(r.problems.join("\n"), /AC1: evidence path is outside the evidence folder/);
});

test("rebuild discards the worker's Summary and Manual steps and orders the criteria", () => {
  const r = checkVerification(doc([ok("AC1", "met", [a]), ok("AC2", "not met", [b]), `- **AC3** — not verifiable — backend only rule`]), CRITERIA, root, []);
  assert.doesNotMatch(r.rebuilt!, /worker wrote this/);
  assert.doesNotMatch(r.rebuilt!, /invented by the worker/);
  const lines = r.rebuilt!.split("\n").filter((l) => l.startsWith("- **AC"));
  assert.deepEqual(lines.map((l) => /AC\d/.exec(l)![0]), ["AC3", "AC2", "AC1"]);
  const again = checkVerification(r.rebuilt!, CRITERIA, root, []);
  assert.equal(again.ok, true, again.problems.join("; "));
  assert.equal(again.rebuilt, r.rebuilt);
});

test("AC11 manual steps come from the server's handover records", () => {
  const r = checkVerification(full(), CRITERIA, root, [handover()]);
  assert.equal(r.ok, true);
  assert.match(r.rebuilt!, /- H1 — log in with MFA — done 2026-01-01T10:05:00.000Z by developer — note: ok/);
  const open = checkVerification(full(), CRITERIA, root, [handover({ outcome: "open", done_at: undefined })]);
  assert.equal(open.ok, false);
  assert.match(open.problems.join("\n"), /handover H1 is still open/);
  assert.match(r.rebuilt!, new RegExp(`\`${a.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")}\``));
});

test("redaction: a secret in an observation is redacted in the rebuilt text", () => {
  const secret = `sk-${"a1B2c3D4e5".repeat(3)}`;
  const r = checkVerification(doc([`- **AC1** — met — saw key ${secret} on screen — evidence: \`${a}\``, ok("AC2", "met", [b]), ok("AC3", "met", [c])]), CRITERIA, root, [handover({ reason: `use ${secret}` })]);
  assert.equal(r.ok, true, r.problems.join("; "));
  assert.doesNotMatch(r.rebuilt!, new RegExp(secret));
  assert.match(r.rebuilt!, /REDACTED/);
});

test("parse and render round trip keeps verdicts, evidence and defects", () => {
  const p = parseVerification(full());
  assert.equal(p.title, "webhook retry");
  assert.equal(p.criteria.length, 3);
  assert.deepEqual(p.criteria[0].evidence, [a]);
  assert.deepEqual(p.defects, ["the retry button is hidden on small screens"]);
  const text = renderVerification({ title: p.title, meta: { Branch: "story/x" }, criteria: p.criteria, steps: [], defects: [] });
  assert.match(text, /- Branch: story\/x/);
  assert.match(text, /## Manual steps\n- none/);
});
