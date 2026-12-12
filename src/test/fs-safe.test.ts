import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { writeFileAtomic, renameWhenFree } from "../shared/fs-safe.js";

const holder = `
  const { openSync, closeSync } = require("node:fs");
  const fd = openSync(process.argv[1], "r");
  process.stdout.write("open\\n");
  setTimeout(() => { closeSync(fd); process.exit(0); }, 300);
`;

function holdOpen(file: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, ["-e", holder, file], { stdio: ["ignore", "pipe", "inherit"] });
    p.on("error", reject);
    p.stdout.once("data", () => resolve());
  });
}

test("writeFileAtomic waits out a reader that briefly holds the target open", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sdlc-fs-"));
  const file = join(dir, "policy.json");
  writeFileSync(file, "old");
  await holdOpen(file);
  assert.doesNotThrow(() => writeFileAtomic(file, "new"));
  assert.equal(readFileSync(file, "utf8"), "new");
});

test("writeFileAtomic does not retry an error that is not a busy file", () => {
  const dir = mkdtempSync(join(tmpdir(), "sdlc-fs-"));
  const started = Date.now();
  assert.throws(() => writeFileAtomic(join(dir, "missing", "policy.json"), "x"), (e: any) => e.code === "ENOENT");
  assert.ok(Date.now() - started < 200);
});

function failingRename(code: string) {
  const calls: number[] = [];
  const rename = () => { calls.push(Date.now()); throw Object.assign(new Error(code + ": simulated"), { code }); };
  return { calls, rename };
}

test("a rename that stays busy is tried 20 times, then the original error is thrown and the temp file is removed", () => {
  const dir = mkdtempSync(join(tmpdir(), "sdlc-fs-"));
  const tmp = join(dir, "policy.json.tmp");
  writeFileSync(tmp, "new");
  const { calls, rename } = failingRename("EPERM");
  assert.throws(() => renameWhenFree(tmp, join(dir, "policy.json"), rename), (e: any) => e.code === "EPERM");
  assert.equal(calls.length, 20);
  assert.equal(existsSync(tmp), false);
  assert.equal(existsSync(join(dir, "policy.json")), false, "the target is not created by a failed write");
});

test("an error that is not a busy file is thrown at once and still removes the temp file", () => {
  const dir = mkdtempSync(join(tmpdir(), "sdlc-fs-"));
  const tmp = join(dir, "policy.json.tmp");
  writeFileSync(tmp, "new");
  const { calls, rename } = failingRename("EXDEV");
  assert.throws(() => renameWhenFree(tmp, join(dir, "policy.json"), rename), (e: any) => e.code === "EXDEV");
  assert.equal(calls.length, 1);
  assert.equal(existsSync(tmp), false);
});
