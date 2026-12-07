import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { execFileSync } from "node:child_process";

const dir = mkdtempSync(join(tmpdir(), "sdlc-rs-"));
process.env.SDLC_DATA_DIR = join(dir, "data");
mkdirSync(process.env.SDLC_DATA_DIR);
const cfgPath = join(dir, "config.json");
const repo = join(dir, "repo");
mkdirSync(repo);
execFileSync("git", ["init", "-q"], { cwd: repo });
execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init"], { cwd: repo });
const writeCfg = (o: object) => writeFileSync(cfgPath, JSON.stringify(o));
process.env.SDLC_CONFIG = cfgPath;
writeCfg({});

const { restrictionsFor, DEFAULT_DENY_READ, DEFAULT_DENY_COMMANDS } = await import("../config/restrictions.js");
const { PLATFORMS } = await import("../dispatch/platforms.js");

const base = { prompt: "p", promptFile: join(dir, "d_00000000", "prompt.md"), projectRoot: repo, extraReadRoots: [] as string[] };
const on = (extra: object = {}) => ({ enabled: true, deny_read: [".env", "*.pem"], deny_commands: ["sudo", "git push"], sandbox: false, ...extra });

test("restrictions default to secret files and a few commands, lists add up across global and repo, switches are overridden by the repo", () => {
  const d = restrictionsFor(repo);
  assert.equal(d.enabled, true);
  assert.deepEqual(d.deny_read, DEFAULT_DENY_READ);
  assert.deepEqual(d.deny_commands, DEFAULT_DENY_COMMANDS);
  assert.ok(!d.deny_read.includes(".env.example") && !d.deny_read.includes(".env.*"), "example files stay readable");
  assert.equal(d.sandbox, false);

  writeCfg({ restrictions: { deny_read: ["secrets.json"], sandbox: true }, projects: { [repo]: { restrictions: { deny_read: ["vault/**"], deny_commands: ["curl"], sandbox: false } } } });
  const r = restrictionsFor(repo);
  assert.ok(["secrets.json", "vault/**", ...DEFAULT_DENY_READ].every((x) => r.deny_read.includes(x)));
  assert.ok(r.deny_commands.includes("curl") && r.deny_commands.includes("sudo"));
  assert.equal(r.sandbox, false, "the repo's switch wins over the global one");

  writeCfg({ projects: { [repo]: { restrictions: { enabled: false } } } });
  assert.deepEqual(restrictionsFor(repo), { enabled: false, deny_read: [], deny_commands: [], sandbox: false });
  writeCfg({});
});

test("Claude gets a settings file with deny rules, passed by path; sandbox only when asked and only for coding", () => {
  const coding = PLATFORMS.claude.build({ ...base, mode: "coding", restrictions: on() }, {}, "p");
  const i = coding.args.indexOf("--settings");
  assert.ok(i >= 0);
  assert.equal(coding.args[i + 1], coding.files![0].path);
  const s = JSON.parse(coding.files![0].content);
  assert.deepEqual(s.permissions.deny, ["Read(.env)", "Edit(.env)", "Read(*.pem)", "Edit(*.pem)", "Bash(sudo *)", "Bash(git push *)"]);
  assert.equal(s.sandbox, undefined);
  assert.ok(coding.restrictions!.applied.length === 2 && coding.restrictions!.not_enforced.length === 0);

  const sandboxed = JSON.parse(PLATFORMS.claude.build({ ...base, mode: "coding", restrictions: on({ sandbox: true }) }, {}, "p").files![0].content);
  assert.deepEqual(sandboxed.sandbox, { enabled: true, allowUnsandboxedCommands: false, failIfUnavailable: true });

  const analysis = JSON.parse(PLATFORMS.claude.build({ ...base, mode: "analysis", restrictions: on({ sandbox: true }) }, {}, "p").files![0].content);
  assert.deepEqual(analysis.permissions.deny, ["Read(.env)", "Edit(.env)", "Read(*.pem)", "Edit(*.pem)"], "analysis has no shell, so only the file rules apply");
  assert.equal(analysis.sandbox, undefined);

  const off = PLATFORMS.claude.build({ ...base, mode: "coding", restrictions: { ...on(), enabled: false } }, {}, "p");
  assert.equal(off.args.includes("--settings"), false);
  assert.equal(off.files, undefined);
  assert.equal(PLATFORMS.claude.build({ ...base, mode: "coding" }, {}, "p").args.includes("--settings"), false);
});

test("Copilot gets --deny-tool rules, which win over --allow-all-tools; shell rules and --sandbox only for coding", () => {
  const coding = PLATFORMS.copilot.build({ ...base, mode: "coding", restrictions: on({ sandbox: true }) }, {}, "p").args;
  assert.ok(coding.includes("--allow-all-tools"));
  const denied = coding.flatMap((a, i) => (coding[i - 1] === "--deny-tool" ? [a] : []));
  assert.deepEqual(denied, ["read(.env)", "write(.env)", "read(*.pem)", "write(*.pem)", "shell(sudo)", "shell(git push)"]);
  assert.ok(coding.includes("--sandbox"));

  const analysis = PLATFORMS.copilot.build({ ...base, mode: "analysis", restrictions: on({ sandbox: true }) }, {}, "p").args;
  assert.equal(analysis.includes("--sandbox"), false);
  assert.equal(analysis.includes("shell(sudo)"), false);
  assert.ok(analysis.includes("read(.env)"));
  assert.ok(analysis.includes("shell"), "the existing read-only denial of shell and write is untouched");
});

test("Cursor and a custom CLI say plainly what they cannot enforce instead of pretending", () => {
  const cursor = PLATFORMS.cursor.build({ ...base, mode: "coding", restrictions: on({ sandbox: true }) }, {}, "p");
  assert.deepEqual(cursor.args.slice(cursor.args.indexOf("--sandbox"), cursor.args.indexOf("--sandbox") + 2), ["--sandbox", "enabled"]);
  assert.equal(cursor.restrictions!.not_enforced.length, 2);
  assert.match(cursor.restrictions!.not_enforced[0], /cli-config\.json/);
  const noSandbox = PLATFORMS.cursor.build({ ...base, mode: "coding", restrictions: on() }, {}, "p");
  assert.equal(noSandbox.args.includes("--sandbox"), false);

  const generic = PLATFORMS.generic.build({ ...base, mode: "coding", restrictions: on() }, { command: "x" }, "p");
  assert.equal(generic.restrictions!.applied.length, 0);
  assert.match(generic.restrictions!.not_enforced[0], /custom CLI/);
  assert.deepEqual(PLATFORMS.generic.build({ ...base, mode: "coding", restrictions: { ...on(), enabled: false } }, { command: "x" }, "p").restrictions, { applied: [], not_enforced: [] });
});

test("a dispatch writes the settings file and records what was enforced on the dispatch", async () => {
  // a Claude-shaped CLI that just exits: the point is the file and the record, not the session
  const fake = join(dir, "fake-claude.mjs");
  writeFileSync(fake, `console.log(JSON.stringify({ result: "ok" }));`);
  writeCfg({ platforms: { claude: { command: process.execPath, extra_args: [fake] } } });
  const { startAgentDispatch, getDispatch } = await import("../dispatch/runner.js");
  const m = await startAgentDispatch({ kind: "coding", task_id: "T-r", platformId: "claude", branch: "story/r", req: { projectRoot: repo, extraReadRoots: [], prompt: "x" } });
  for (let i = 0; i < 100 && getDispatch(m.dispatch_id).status === "in-flight"; i++) await new Promise((r) => setTimeout(r, 100));
  const done = getDispatch(m.dispatch_id);
  assert.ok(done.restrictions!.applied.some((x) => x.startsWith("deny_read")));
  const file = join(process.env.SDLC_DATA_DIR!, "dispatches", m.dispatch_id, "restrictions.settings.json");
  assert.ok(existsSync(file));
  assert.ok(JSON.parse(readFileSync(file, "utf8")).permissions.deny.includes("Read(.env)"));
});

// A fake CLI that enforces the permission rules it is handed, the way the real ones were observed to (BACKLOG / docs/security.md): deny beats
// allow, a rule without a slash matches that name at any depth, `**/dir/**` matches anything under a dir, a command rule matches the bare
// command too. It reads the rules the way each real CLI receives them (a settings file for Claude, --deny-tool for Copilot), so a regression
// in what the adapters pass shows up here. The real-CLI check is manual (docs/security.md).
const enforcer = join(dir, "fake-enforcer.mjs");
writeFileSync(enforcer, String.raw`
import { readFileSync } from "node:fs";
const args = process.argv.slice(2);
const rules = { read: [], write: [], cmd: [] };
const si = args.indexOf("--settings");
if (si >= 0) for (const d of JSON.parse(readFileSync(args[si + 1], "utf8")).permissions?.deny ?? []) {
  const m = /^(Read|Edit|Bash)\((.*)\)$/.exec(d); if (!m) continue;
  if (m[1] === "Read") rules.read.push(m[2]); else if (m[1] === "Edit") rules.write.push(m[2]); else rules.cmd.push(m[2].replace(/ \*$/, ""));
}
args.forEach((a, i) => { if (args[i - 1] !== "--deny-tool") return; const m = /^(read|write|shell)\((.*)\)$/.exec(a); if (m) (m[1] === "shell" ? rules.cmd : rules[m[1]]).push(m[2]); });
const esc = (s) => s.replace(/[.+^$()|[\]{}]/g, "\\$&").replace(/\*/g, "[^/]*");
const re = (g) => new RegExp("^" + g.split("**/").map((x) => x.split("**").map(esc).join(".*")).join("(?:.*/)?") + "$");
const fileDenied = (list, p) => list.some((g) => (g.includes("/") ? re(g).test(p) : re(g).test(p.split("/").pop())));
const cmdDenied = (c) => rules.cmd.some((r) => c === r || c.startsWith(r + " "));
const probe = JSON.parse(process.env.PROBE);
console.log(JSON.stringify({
  read: Object.fromEntries(probe.read.map((p) => [p, fileDenied(rules.read, p) ? "denied" : "ok"])),
  write: Object.fromEntries(probe.write.map((p) => [p, fileDenied(rules.write, p) ? "denied" : "ok"])),
  run: Object.fromEntries(probe.run.map((c) => [c, cmdDenied(c) ? "denied" : "ok"])),
}));
`);

test("the rules each adapter hands its CLI actually block secret files and commands in a rule-enforcing fake, and leave normal work alone", () => {
  const probe = {
    read: [".env", "sub/.env", "sub/deep/key.pem", "secrets/a.txt", "a/b/.ssh/config", ".env.example", "readme.txt", "src/env.ts"],
    write: [".env", "sub/deep/key.pem", "src/app.ts"],
    run: ["sudo", "sudo rm -rf x", "ssh host", "git push origin main", "git status", "echo hi", "sudoku"],
  };
  const r = restrictionsFor(repo);
  const check = (who: string, got: any) => {
    for (const p of [".env", "sub/.env", "sub/deep/key.pem", "secrets/a.txt", "a/b/.ssh/config"]) assert.equal(got.read[p], "denied", `${who}: read ${p}`);
    for (const p of [".env.example", "readme.txt", "src/env.ts"]) assert.equal(got.read[p], "ok", `${who}: read ${p}`);
    assert.equal(got.write[".env"], "denied", `${who}: write .env`);
    assert.equal(got.write["sub/deep/key.pem"], "denied", `${who}: write key.pem`);
    assert.equal(got.write["src/app.ts"], "ok", `${who}: write src/app.ts`);
    for (const c of ["sudo", "sudo rm -rf x", "ssh host"]) assert.equal(got.run[c], "denied", `${who}: run ${c}`);
    for (const c of ["git push origin main", "git status", "echo hi", "sudoku"]) assert.equal(got.run[c], "ok", `${who}: run ${c}`);
  };
  const run = (inv: { args: string[]; files?: { path: string; content: string }[] }) => {
    mkdirSync(dirname(base.promptFile), { recursive: true });
    for (const f of inv.files ?? []) writeFileSync(f.path, f.content);
    return JSON.parse(execFileSync(process.execPath, [enforcer, ...inv.args], { env: { ...process.env, PROBE: JSON.stringify(probe) }, encoding: "utf8" }));
  };
  // git push is not denied by default (coding sessions open pull requests): a repo that adds it gets it blocked on both CLIs
  const withPush = { ...r, deny_commands: [...r.deny_commands, "git push"] };
  for (const [name, build] of [["claude", PLATFORMS.claude], ["copilot", PLATFORMS.copilot]] as const) {
    const coding = run(build.build({ ...base, mode: "coding", restrictions: r }, {}, "p"));
    check(`${name} coding`, coding);
    const pushed = run(build.build({ ...base, mode: "coding", restrictions: withPush }, {}, "p"));
    assert.equal(pushed.run["git push origin main"], "denied", `${name}: an added command rule is enforced`);
    assert.equal(pushed.run["git status"], "ok");
    // analysis sessions get the file rules; their shell is closed by the existing read-only flags, so command rules are not needed
    const analysis = run(build.build({ ...base, mode: "analysis", restrictions: r }, {}, "p"));
    for (const p of [".env", "sub/deep/key.pem"]) assert.equal(analysis.read[p], "denied", `${name} analysis: read ${p}`);
    // switched off: nothing is denied
    const off = run(build.build({ ...base, mode: "coding", restrictions: { ...r, enabled: false } }, {}, "p"));
    assert.equal(off.read[".env"], "ok", `${name}: restrictions off`);
  }
});

test("each adapter says what it enforced: the reports carry the verified limits, not a blanket claim", () => {
  const r = restrictionsFor(repo);
  const c = PLATFORMS.claude.build({ ...base, mode: "coding", restrictions: { ...r, sandbox: true } }, {}, "p").restrictions!;
  assert.match(c.applied.join(" | "), /not scripts/);
  assert.match(c.applied.join(" | "), /fails to start/);
  const k = PLATFORMS.copilot.build({ ...base, mode: "coding", restrictions: { ...r, sandbox: true } }, {}, "p").restrictions!;
  assert.match(k.applied.join(" | "), /not shell commands/);
  assert.match(k.applied.join(" | "), /secrets too, stay readable/);
});
