import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkFreshness, parseHeader, formatFreshness } from "../knowledge/freshness.js";

const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join("\n") + "\n";
const gitIn = (dir: string, when: string | null, ...a: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: dir, encoding: "utf8", env: when ? { ...process.env, GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when } : process.env }).trim();

// repo one: committed on 2026-01-01; a page saved on 2026-01-02 is judged against it
const repo = mkdtempSync(join(tmpdir(), "fresh-"));
const git = (...a: string[]) => gitIn(repo, null, ...a);
mkdirSync(join(repo, "src"));
writeFileSync(join(repo, "src", "a.ts"), lines(20));
writeFileSync(join(repo, "src", "b.ts"), lines(10));
const FIRST = "2026-01-01T12:00:00Z";
gitIn(repo, FIRST, "init", "-q"); gitIn(repo, FIRST, "add", "-A"); gitIn(repo, FIRST, "commit", "-q", "-m", "one");
const SAVED = "2026-01-02T00:00:00Z";

const page = (cites: string) => `# Orders\n\nType: module\nSummary: How orders work.\nApplies to: src/\nStatus: draft\n\n## Responsibilities\n${cites}\n`;
const check = (md: string) => checkFreshness(repo, md, SAVED);

test("the header is parsed", () => {
  const h = parseHeader(page("- x `src/a.ts:3`"));
  assert.deepEqual([h.title, h.type, h.applies_to, h.status], ["Orders", "module", ["src/"], "draft"]);
  assert.equal(parseHeader("# T\n\nno header").type, null);
});

test("nothing changed since the page was saved: fresh", () => {
  const r = check(page("- x `src/a.ts:3-5`"));
  assert.equal(r.state, "fresh");
  assert.equal(r.since, "2026-01-02");
});

test("a change outside the cited lines is shifted, not stale; a change inside is stale", () => {
  writeFileSync(join(repo, "src", "a.ts"), lines(20).replace("line 15", "changed 15"));
  assert.equal(check(page("- x `src/a.ts:3-5`")).state, "shifted");
  const r = check(page("- x `src/a.ts:14-16`"));
  assert.equal(r.state, "stale");
  assert.equal(r.stale[0].cited, "src/a.ts:14-16");
  assert.match(formatFreshness("orders.md", r), /cited lines changed: src\/a\.ts:14-16/);
  assert.match(formatFreshness("orders.md", r), /changes since the page was saved on 2026-01-02/);
});

test("an insertion inside a cited range is stale; one after it is not", () => {
  writeFileSync(join(repo, "src", "a.ts"), lines(20).replace("line 4\n", "line 4\nnew\n"));
  assert.equal(check(page("- x `src/a.ts:3-5`")).state, "stale");
  assert.equal(check(page("- x `src/a.ts:6-8`")).state, "shifted");
});

test("uncommitted work counts, and a committed change is seen too", () => {
  git("add", "-A"); git("commit", "-q", "-m", "two");
  assert.equal(check(page("- x `src/a.ts:3-5`")).state, "stale");
});

test("a page saved after the change is fresh: only changes since the save count", () => {
  assert.equal(checkFreshness(repo, page("- x `src/a.ts:3-5`"), new Date(Date.now() + 60_000).toISOString()).state, "fresh");
});

test("a deleted cited file is broken", () => {
  rmSync(join(repo, "src", "b.ts"));
  const r = check(page("- x `src/b.ts:1`"));
  assert.equal(r.state, "broken");
  assert.deepEqual(r.missing, ["src/b.ts"]);
});

test("no saved date, a page older than every commit, and a folder that is not a git repository are unknown and say why; no citations is fresh", () => {
  const none = checkFreshness(repo, page("- x `src/a.ts:1`"));
  assert.equal(none.state, "unknown");
  assert.match(none.reason ?? "", /no saved date/);
  const old = checkFreshness(repo, page("- x `src/a.ts:1`"), "2025-06-01T00:00:00Z");
  assert.equal(old.state, "unknown");
  assert.match(old.reason ?? "", /no commit older than the page's saved date \(2025-06-01\)/);
  assert.equal(checkFreshness(tmpdir(), page("- x `src/a.ts:1`"), SAVED).state, "unknown");
  assert.equal(check(page("- no cites")).state, "fresh");
  assert.equal(checkFreshness(repo, page("- x `src/a.ts:1`"), "not a date").state, "unknown");
});

test("a citation that points outside the repo is broken, not read", () => {
  assert.equal(check(page("- x `../etc/passwd:1`")).state, "broken");
});

test("the baseline is the last commit before the page was saved, not the first or the latest", () => {
  const dated = mkdtempSync(join(tmpdir(), "fresh-date-"));
  mkdirSync(join(dated, "src"));
  writeFileSync(join(dated, "src", "a.ts"), lines(20));
  gitIn(dated, "2026-01-01T12:00:00Z", "init", "-q"); gitIn(dated, "2026-01-01T12:00:00Z", "add", "-A"); gitIn(dated, "2026-01-01T12:00:00Z", "commit", "-q", "-m", "one");
  writeFileSync(join(dated, "src", "a.ts"), lines(20).replace("line 15", "changed 15"));
  gitIn(dated, "2026-03-01T12:00:00Z", "commit", "-q", "-am", "two");
  const md = page("- x `src/a.ts:14-16`");
  assert.equal(checkFreshness(dated, md, "2026-02-01T00:00:00Z").state, "stale", "saved before the change");
  assert.equal(checkFreshness(dated, md, "2026-04-01T00:00:00Z").state, "fresh", "saved after the change");
  assert.equal(checkFreshness(dated, page("- x `src/a.ts:3-5`"), "2026-02-01T00:00:00Z").state, "shifted");
});
