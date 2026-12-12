import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "src");
const PEERS = ["workflow", "dispatch", "knowledge"];
const KNOWN_PEER_IMPORTS: string[] = [];

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? sources(p) : p.endsWith(".ts") ? [p] : [];
  });
}

export function importsOf(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/(?:from\s+|import\(\s*)["'](\.{1,2}\/[^"']+)["']/g)) out.push(m[1]);
  return out;
}

function areaOf(srcRelative: string): string {
  const parts = srcRelative.split(/[\\/]/);
  return parts[0] === "sdlc" ? parts[1] : parts[0];
}

export function edges(files: Record<string, string>): { from: string; to: string }[] {
  const out: { from: string; to: string }[] = [];
  for (const [file, text] of Object.entries(files)) {
    for (const spec of importsOf(text)) {
      const target = relative(SRC, resolve(SRC, dirname(file), spec)).replace(/\.js$/, "");
      out.push({ from: file.split(sep).join("/").replace(/\.ts$/, ""), to: target.split(sep).join("/") });
    }
  }
  return out;
}

export function peerViolations(files: Record<string, string>): string[] {
  return edges(files)
    .filter((e) => PEERS.includes(areaOf(e.from)) && PEERS.includes(areaOf(e.to)) && areaOf(e.from) !== areaOf(e.to))
    .map((e) => `${e.from} -> ${e.to}`)
    .sort();
}

export function coreViolations(files: Record<string, string>): string[] {
  return edges(files)
    .filter((e) => areaOf(e.from) === "core" && !["core", "shared"].includes(areaOf(e.to)))
    .map((e) => `${e.from} -> ${e.to}`)
    .sort();
}

function load(): Record<string, string> {
  const files: Record<string, string> = {};
  for (const f of sources(SRC)) {
    const rel = relative(SRC, f);
    if (areaOf(rel) === "test") continue;
    files[rel] = readFileSync(f, "utf8");
  }
  return files;
}

test("workflow, dispatch and knowledge do not import each other beyond the known list", () => {
  assert.deepEqual(peerViolations(load()), KNOWN_PEER_IMPORTS);
});

test("src/core imports only shared and itself", () => {
  assert.deepEqual(coreViolations(load()), []);
});

export function coreWordViolations(files: Record<string, string>): string[] {
  const out: string[] = [];
  for (const [file, text] of Object.entries(files)) {
    if (areaOf(file) !== "core") continue;
    for (const w of ["analysis", "coding", "verify", "task", "stage", "branch"]) {
      if (new RegExp(`\\b${w}\\b`, "i").test(text)) out.push(`${file.split(sep).join("/")}: ${w}`);
    }
  }
  return out.sort();
}

export function spawnCallers(files: Record<string, string>): string[] {
  return Object.entries(files)
    .map(([f, t]) => [f.split(sep).join("/").replace(/\.ts$/, "").replace(/^sdlc\//, ""), t] as const)
    .filter(([f, t]) => !f.startsWith("core/runtime/") && /\bspawn\(/.test(t))
    .map(([f]) => f)
    .sort();
}

const KNOWN_SPAWN_CALLERS = ["autopilot/agent", "autopilot/runner-log", "dispatch/verify-session", "stores/hooks"];

test("only core/runtime starts worker and command processes, beyond the known list", () => {
  assert.deepEqual(spawnCallers(load()), KNOWN_SPAWN_CALLERS);
});

test("src/core has no SDLC words", () => {
  assert.deepEqual(coreWordViolations(load()), []);
});

test("the scanner reports a cross-folder import and a core import of another layer", () => {
  const files = {
    [join("workflow", "a.ts")]: `import { x } from "../dispatch/b.js";`,
    [join("dispatch", "b.ts")]: `const m = await import("../sdlc/knowledge/c.js");`,
    [join("knowledge", "c.ts")]: `import { y } from "../shared/d.js";`,
    [join("core", "e.ts")]: `import { z } from "../config/f.js";\nimport { w } from "./g.js";\nimport { v } from "../shared/h.js";`,
  };
  assert.deepEqual(peerViolations(files), ["dispatch/b -> knowledge/c", "workflow/a -> dispatch/b"]);
  assert.deepEqual(coreViolations(files), ["core/e -> config/f"]);
});
