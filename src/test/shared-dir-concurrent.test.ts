import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

// Two "clones" = two separate private data dirs and two OS processes pointing at one shared_dir.
const root = mkdtempSync(join(tmpdir(), "sdlc-shc-"));
const shared = join(root, "team");
const here = fileURLToPath(import.meta.url);


function worker(clone: string, n: number): Promise<number> {
  const cfg = join(root, clone, "config.json");
  writeFileSync(cfg, JSON.stringify({ shared_dir: shared, projects: { "/work/api": { slug: "api" } } }));
  const code = `
    const { writeLearning } = await import(${JSON.stringify(new URL("../stores/learnings.js", import.meta.url).href)});
    const { updatePolicy, loadPolicy } = await import(${JSON.stringify(new URL("../workflow/policy.js", import.meta.url).href)});
    for (let i = 0; i < ${n}; i++) {
      writeLearning("${clone} note " + i, "/work/api");
      updatePolicy({ max_test_retries: ${clone === "a" ? 1 : 2} });
      loadPolicy();
    }`;
  return new Promise((res) => {
    const p = spawn(process.execPath, ["--input-type=module", "-e", code], {
      env: { ...process.env, SDLC_DATA_DIR: join(root, clone, "private"), SDLC_CONFIG: cfg }, stdio: "inherit",
    });
    p.on("exit", (c) => res(c ?? 1));
  });
}

test("two processes writing one shared_dir lose no notes and never corrupt policy.json", async () => {
  mkdirSyncAll();
  const [a, b] = await Promise.all([worker("a", 8), worker("b", 8)]);
  assert.equal(a, 0); assert.equal(b, 0);
  const notes = readFileSync(join(shared, "learnings", "api.md"), "utf8").split("\n").filter((l) => l.startsWith("- ["));
  assert.equal(notes.length, 16, "every note from both clones is kept (no lost update)");
  assert.doesNotThrow(() => JSON.parse(readFileSync(join(shared, "policy.json"), "utf8")));
  assert.ok([1, 2].includes(JSON.parse(readFileSync(join(shared, "policy.json"), "utf8")).max_test_retries));
  assert.equal(readdirSync(shared).some((f) => f.endsWith(".lock") || f.endsWith(".tmp")), false);
  assert.equal(existsSync(join(shared, "learnings", "api.md.lock")), false);
  assert.equal(existsSync(join(root, "a", "private", "tasks")), false, "tasks stay private to each clone");
});

function mkdirSyncAll() {
  for (const c of ["a", "b"]) require_mkdir(join(root, c));
}
import { mkdirSync } from "node:fs";
function require_mkdir(d: string) { mkdirSync(d, { recursive: true }); }
