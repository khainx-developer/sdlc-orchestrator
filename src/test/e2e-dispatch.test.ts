import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

const dir = mkdtempSync(join(tmpdir(), "sdlc-e2e-"));
process.env.SDLC_DATA_DIR = join(dir, "data");
mkdirSync(process.env.SDLC_DATA_DIR);

// fake AI sessions: one writes a spec inside e2e/, one also edits production code
const goodSession = join(dir, "good.mjs");
writeFileSync(goodSession, `import { writeFileSync, mkdirSync } from "node:fs"; mkdirSync("e2e", { recursive: true }); writeFileSync("e2e/ac1.spec.txt", "spec"); console.log("done");`);
const badSession = join(dir, "bad.mjs");
writeFileSync(badSession, `import { writeFileSync, mkdirSync } from "node:fs"; mkdirSync("e2e", { recursive: true }); writeFileSync("e2e/ac1.spec.txt", "spec"); writeFileSync("prod.txt", "changed"); console.log("done");`);

const repo = join(dir, "repo");
mkdirSync(repo);
const cfgPath = join(dir, "config.json");
const setCfg = (project: object, extra: object = {}) => writeFileSync(cfgPath, JSON.stringify({
  default_platform: "good", ...extra,
  platforms: { good: { command: process.execPath, args: [goodSession], prompt_via: "file" }, bad: { command: process.execPath, args: [badSession], prompt_via: "file" } },
  projects: { [repo]: project },
}));
process.env.SDLC_CONFIG = cfgPath;
setCfg({});

const git = (cwd: string, ...a: string[]) => execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...a], { cwd, encoding: "utf8" }).trim();
git(repo, "init", "-q", "-b", "main");
writeFileSync(join(repo, "prod.txt"), "original");
git(repo, "add", "-A");
git(repo, "commit", "-q", "-m", "init");

const { startAgentDispatch, getDispatch } = await import("../dispatch/runner.js");
const { verifyE2e } = await import("../dispatch/verify.js");
const { e2eSettings, repoSettings } = await import("../config/config.js");

async function wait(id: string) {
  for (let i = 0; i < 100; i++) { const m = getDispatch(id); if (m.status !== "in-flight") return m; await new Promise((r) => setTimeout(r, 100)); }
  throw new Error("dispatch never finished");
}
const node = (code: string) => `"${process.execPath}" -e "${code}"`;
const start = (platformId: string, e2eCommand: string) => startAgentDispatch({
  kind: "e2e", task_id: "T-e2e", platformId, branch: "story/e2e", e2ePaths: ["e2e"], e2eCommand,
  req: { projectRoot: repo, extraReadRoots: [], prompt: "x" },
});

test("e2e settings are empty until both are configured", () => {
  assert.deepEqual(e2eSettings(repo), { command: null, paths: [] });
  setCfg({ e2e_command: "  pnpm e2e  ", e2e_paths: ["e2e"] });
  assert.deepEqual(e2eSettings(repo), { command: "pnpm e2e", paths: ["e2e"] });
  setCfg({});
});

test("verifyE2e: writes outside e2e_paths fail the dispatch even when scope_check is off", () => {
  const settings = { ...repoSettings(repo), scope_check: "off" as const, scope_allow: ["pnpm-lock.yaml"] };
  const ok = verifyE2e({ settings, touched: ["e2e/a.spec.ts", "pnpm-lock.yaml"], e2ePaths: ["e2e"] });
  assert.deepEqual(ok.e2e_files, ["e2e/a.spec.ts"]);
  assert.equal(ok.scope_violation, undefined);
  const bad = verifyE2e({ settings, touched: ["e2e/a.spec.ts", "src/app.ts"], e2ePaths: ["e2e"] });
  assert.deepEqual(bad.scope_violation, ["src/app.ts"]);
  assert.equal(bad.scope_check, "fail");
});

test("a clean session: the server runs the e2e command itself and records a pass", async () => {
  const m = await wait((await start("good", node("process.exit(0)"))).dispatch_id);
  assert.equal(m.status, "completed");
  assert.deepEqual(m.e2e_files, ["e2e/ac1.spec.txt"]);
  assert.equal(m.e2e_passed, true);
  assert.equal(m.e2e_exit_code, 0);
});

test("failing e2e tests are a finding: the dispatch completes with e2e_passed false and the output tail", async () => {
  const m = await wait((await start("good", node("console.log('AC3 failed: expected 409'); process.exit(3)"))).dispatch_id);
  assert.equal(m.status, "completed");
  assert.equal(m.e2e_passed, false);
  assert.equal(m.e2e_exit_code, 3);
  assert.match(m.e2e_output ?? "", /AC3 failed: expected 409/);
});

test("a session that edits production code fails and the e2e command is never run", async () => {
  const marker = join(repo, "ran.txt"); // the e2e command runs in the repo folder
  const m = await wait((await start("bad", node("require('fs').writeFileSync('ran.txt','1')"))).dispatch_id);
  assert.equal(m.status, "failed");
  assert.deepEqual(m.scope_violation, ["prod.txt"]);
  assert.equal(m.scope_check, "fail");
  assert.equal(m.e2e_passed, undefined);
  assert.equal(existsSync(marker), false);
});

test("secrets in the e2e output are redacted before they are kept", async () => {
  const m = await wait((await start("good", node("console.log('token ghp_' + 'a'.repeat(36)); process.exit(1)"))).dispatch_id);
  assert.equal(m.e2e_passed, false);
  assert.doesNotMatch(m.e2e_output ?? "", /ghp_a{36}/);
});
