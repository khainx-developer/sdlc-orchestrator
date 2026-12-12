import { test } from "node:test";
import assert from "node:assert/strict";
import { withGitBashOnPath, type BashProbe } from "../ai-runtime-adapter/runtime/git-bash.js";

const STUB = "C:\\Users\\me\\AppData\\Local\\Microsoft\\WindowsApps\\bash.exe";
const GIT_BIN = "C:\\Program Files\\Git\\bin";

function probe(o: { bash?: string[]; git?: string[]; files?: string[] }): BashProbe {
  const files = new Set(o.files ?? []);
  return {
    where: (c) => (c === "bash" ? o.bash ?? [] : c === "git" ? o.git ?? [] : []),
    exists: (p) => files.has(p),
  };
}

const env = () => ({ Path: "C:\\Windows\\System32;C:\\tools", HOME: "x" });

test("git bash: the WSL launcher stub on PATH is replaced by Git Bash found through git.exe", () => {
  const out = withGitBashOnPath(env(), "win32", probe({ bash: [STUB], git: ["C:\\Program Files\\Git\\cmd\\git.exe"], files: [`${GIT_BIN}\\bash.exe`] }));
  assert.equal(out.Path, `${GIT_BIN};C:\\Windows\\System32;C:\\tools`);
  assert.equal(out.HOME, "x");
});

test("git bash: no bash on PATH at all also gets Git Bash", () => {
  const out = withGitBashOnPath(env(), "win32", probe({ git: ["C:\\Program Files\\Git\\cmd\\git.exe"], files: [`${GIT_BIN}\\bash.exe`] }));
  assert.ok(String(out.Path).startsWith(`${GIT_BIN};`));
});

test("git bash: a real bash first on PATH is left alone", () => {
  const e = env();
  const out = withGitBashOnPath(e, "win32", probe({ bash: ["C:\\msys64\\usr\\bin\\bash.exe", STUB], git: ["C:\\Program Files\\Git\\cmd\\git.exe"], files: [`${GIT_BIN}\\bash.exe`] }));
  assert.equal(out, e);
});

test("git bash: CLAUDE_CODE_GIT_BASH_PATH wins when the file exists", () => {
  const custom = "D:\\tools\\git\\bin\\bash.exe";
  const out = withGitBashOnPath({ ...env(), CLAUDE_CODE_GIT_BASH_PATH: custom }, "win32", probe({ bash: [STUB], files: [custom, `${GIT_BIN}\\bash.exe`] }));
  assert.ok(String(out.Path).startsWith("D:\\tools\\git\\bin;"));
});

test("git bash: the Program Files default is used when git is not on PATH", () => {
  const out = withGitBashOnPath({ ...env(), ProgramFiles: "C:\\Program Files" }, "win32", probe({ bash: [STUB], files: [`${GIT_BIN}\\bash.exe`] }));
  assert.ok(String(out.Path).startsWith(`${GIT_BIN};`));
});

test("git bash: without a Git install the environment is returned unchanged", () => {
  const e = env();
  assert.equal(withGitBashOnPath(e, "win32", probe({ bash: [STUB] })), e);
});

test("git bash: other platforms are untouched", () => {
  const e = env();
  assert.equal(withGitBashOnPath(e, "linux", probe({ bash: [STUB], files: [`${GIT_BIN}\\bash.exe`] })), e);
  assert.equal(withGitBashOnPath(e, "darwin", probe({})), e);
});

test("git bash: the PATH key keeps its own spelling and is created when missing", () => {
  const upper = withGitBashOnPath({ PATH: "C:\\a" }, "win32", probe({ bash: [STUB], files: [`${GIT_BIN}\\bash.exe`], git: ["C:\\Program Files\\Git\\cmd\\git.exe"] }));
  assert.equal(upper.PATH, `${GIT_BIN};C:\\a`);
  assert.equal(upper.Path, undefined);
  const none = withGitBashOnPath({}, "win32", probe({ files: [`${GIT_BIN}\\bash.exe`], git: ["C:\\Program Files\\Git\\cmd\\git.exe"] }));
  assert.equal(none.Path, GIT_BIN);
});
