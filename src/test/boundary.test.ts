import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "src");
const PEERS = ["workflow", "dispatch", "knowledge"];
const KNOWN_PEER_IMPORTS: string[] = [];
const ALLOWED_BELOW: Record<string, string[]> = {
  "ai-runtime-adapter": ["ai-runtime-adapter", "shared"],
  "ai-factory-core": ["ai-factory-core", "ai-runtime-adapter", "shared"],
};
const NO_WORKFLOW_WORDS = ["analysis", "coding", "verify", "task", "stage", "branch"];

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

const unix = (p: string) => p.split(sep).join("/");

function areaOf(srcRelative: string): string {
  const parts = srcRelative.split(/[\\/]/);
  return parts[0] === "plugins" ? parts[2] : parts[0];
}

function layerOf(srcRelative: string): string {
  const first = srcRelative.split(/[\\/]/)[0];
  return ["plugins", "ai-factory-core", "ai-runtime-adapter", "shared", "test"].includes(first) ? first : "outer";
}

export function edges(files: Record<string, string>): { from: string; to: string }[] {
  const out: { from: string; to: string }[] = [];
  for (const [file, text] of Object.entries(files)) {
    for (const spec of importsOf(text)) {
      const target = relative(SRC, resolve(SRC, dirname(file), spec)).replace(/\.js$/, "");
      out.push({ from: unix(file).replace(/\.ts$/, ""), to: unix(target) });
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

export function layerViolations(files: Record<string, string>): string[] {
  return edges(files)
    .filter((e) => ALLOWED_BELOW[layerOf(e.from)] && !ALLOWED_BELOW[layerOf(e.from)].includes(layerOf(e.to)))
    .map((e) => `${e.from} -> ${e.to}`)
    .sort();
}

export function wordViolations(files: Record<string, string>): string[] {
  const out: string[] = [];
  for (const [file, text] of Object.entries(files)) {
    if (!ALLOWED_BELOW[layerOf(file)]) continue;
    for (const w of NO_WORKFLOW_WORDS) {
      if (new RegExp(`\\b${w}\\b`, "i").test(text)) out.push(`${unix(file)}: ${w}`);
    }
  }
  return out.sort();
}

export function spawnCallers(files: Record<string, string>): string[] {
  return Object.entries(files)
    .map(([f, t]) => [unix(f).replace(/\.ts$/, "").replace(/^plugins\/sdlc\//, ""), t] as const)
    .filter(([f, t]) => !f.startsWith("ai-runtime-adapter/runtime/") && /\bspawn\(/.test(t))
    .map(([f]) => f)
    .sort();
}

export function childProcessImporters(files: Record<string, string>, folder: string): string[] {
  return Object.entries(files)
    .map(([f, t]) => [unix(f).replace(/\.ts$/, ""), t] as const)
    .filter(([f, t]) => f.startsWith(folder) && /["'](?:node:)?child_process["']/.test(t))
    .map(([f]) => f.slice(folder.length))
    .sort();
}

export interface ImportStatement { spec: string; typeOnly: boolean }

export function importStatements(text: string): ImportStatement[] {
  const out: ImportStatement[] = [];
  for (const m of text.matchAll(/(?:^|\n)\s*(?:import|export)\s+(type\s+)?[^;]*?\s*from\s+["'](\.{1,2}\/[^"']+)["']/g)) out.push({ spec: m[2], typeOnly: !!m[1] });
  for (const m of text.matchAll(/import\(\s*["'](\.{1,2}\/[^"']+)["']\s*\)/g)) out.push({ spec: m[1], typeOnly: false });
  return out;
}

export function pluginBelowImports(files: Record<string, string>): string[] {
  const out: string[] = [];
  for (const [file, text] of Object.entries(files)) {
    const from = unix(file).replace(/\.ts$/, "");
    if (layerOf(from) !== "plugins") continue;
    for (const st of importStatements(text)) {
      const target = unix(relative(SRC, resolve(SRC, dirname(file), st.spec))).replace(/\.js$/, "");
      if (!["ai-factory-core", "ai-runtime-adapter"].includes(layerOf(target))) continue;
      if (st.typeOnly || target === "ai-factory-core/client") continue;
      out.push(`${from.replace(/^plugins\/sdlc\//, "")} -> ${target}`);
    }
  }
  return [...new Set(out)].sort();
}

function load(): Record<string, string> {
  const files: Record<string, string> = {};
  for (const f of sources(SRC)) {
    const rel = relative(SRC, f);
    if (layerOf(rel) === "test") continue;
    files[rel] = readFileSync(f, "utf8");
  }
  return files;
}

const KNOWN_SPAWN_CALLERS: string[] = [];

const KNOWN_PLUGIN_CHILD_PROCESS_IMPORTERS: string[] = [
  "dispatch/checkout",
  "dispatch/git",
  "dispatch/precheck",
  "dispatch/review",
  "dispatch/security",
  "dispatch/shape-check",
  "evals/run",
  "stores/knowledge-storage",
  "workflow/ci-detect",
  "workflow/service",
];

const KNOWN_PLUGIN_BELOW_IMPORTS: string[] = [
  "autopilot/agent -> ai-runtime-adapter/runtime/process",
  "autopilot/agent -> ai-runtime-adapter/runtime/spawn",
  "autopilot/runner-log -> ai-runtime-adapter/runtime/spawn",
  "dispatch/context -> ai-factory-core/groups/rotation",
  "dispatch/factory-client -> ai-runtime-adapter/platforms/platforms",
  "dispatch/factory-client -> ai-factory-core/events/bus",
  "dispatch/factory-client -> ai-factory-core/groups/resolve",
  "dispatch/factory-client -> ai-runtime-adapter/runtime/process",
  "dispatch/factory-client -> ai-factory-core/usage/usage",
  "dispatch/hook-subscriber -> ai-factory-core/events/bus",
  "dispatch/pipeline -> ai-factory-core/e2e-run",
  "dispatch/repo-instructions -> ai-runtime-adapter/platforms/platforms",
  "dispatch/runner -> ai-runtime-adapter/platforms/copilot-trust",
  "dispatch/runner -> ai-runtime-adapter/platforms/platforms",
  "dispatch/runner -> ai-runtime-adapter/runtime/local",
  "dispatch/runner -> ai-runtime-adapter/runtime/process",
  "dispatch/runner -> ai-factory-core/events/bus",
  "dispatch/runner -> ai-factory-core/execution/service",
  "dispatch/runner -> ai-factory-core/execution/run-command",
  "dispatch/runner -> ai-factory-core/usage/usage",
  "dispatch/verify-session -> ai-runtime-adapter/platforms/platforms",
  "dispatch/verify-session -> ai-runtime-adapter/runtime/process",
  "dispatch/verify-session -> ai-runtime-adapter/runtime/spawn",
  "stores/dispatch-record -> ai-factory-core/execution/record",
  "stores/hooks -> ai-runtime-adapter/runtime/spawn",
  "stores/knowledge-storage -> ai-runtime-adapter/restrictions/restrictions",
  "stores/usage -> ai-factory-core/usage/usage",
];

test("workflow, dispatch and knowledge do not import each other beyond the known list", () => {
  assert.deepEqual(peerViolations(load()), KNOWN_PEER_IMPORTS);
});

test("ai-runtime-adapter import only shared and themselves; ai-factory-core imports only ai-runtime-adapter, shared and itself", () => {
  assert.deepEqual(layerViolations(load()), []);
});

test("only ai-runtime-adapter/runtime starts worker and command processes, beyond the known list", () => {
  assert.deepEqual(spawnCallers(load()), KNOWN_SPAWN_CALLERS);
});

test("ai-factory-core does not import node:child_process", () => {
  assert.deepEqual(childProcessImporters(load(), "ai-factory-core/"), []);
});

test("the SDLC plugin imports node:child_process only in the known list, which may only shrink", () => {
  assert.deepEqual(childProcessImporters(load(), "plugins/sdlc/"), [...KNOWN_PLUGIN_CHILD_PROCESS_IMPORTERS].sort());
});

test("the child_process scanner reports only files under the given folder", () => {
  const files = {
    "ai-factory-core/a.ts": 'import { spawn } from "node:child_process";',
    "ai-factory-core/b.ts": 'import { x } from "./a.js";',
    "plugins/sdlc/dispatch/git.ts": 'import { execFile } from "child_process";',
  };
  assert.deepEqual(childProcessImporters(files, "ai-factory-core/"), ["a"]);
  assert.deepEqual(childProcessImporters(files, "plugins/sdlc/"), ["dispatch/git"]);
});

test("ai-factory-core and ai-runtime-adapter have no workflow words", () => {
  assert.deepEqual(wordViolations(load()), []);
});

test("a plugin reaches Core and the ai-runtime-adapter only through ai-factory-core/client and type imports, beyond the known list", () => {
  assert.deepEqual(pluginBelowImports(load()), [...KNOWN_PLUGIN_BELOW_IMPORTS].sort());
});

test("the layer scanner reports a lower layer importing a higher one, and nothing else", () => {
  const files = {
    [join("ai-runtime-adapter", "a.ts")]: `import { x } from "../ai-factory-core/events/bus.js";\nimport { s } from "../shared/paths.js";\nimport { o } from "./b.js";`,
    [join("ai-factory-core", "c.ts")]: `import { a } from "../ai-runtime-adapter/platforms/platforms.js";\nimport { p } from "../plugins/sdlc/workflow/service.js";\nimport { m } from "../mcp/dispatch/shared.js";\nimport { cli } from "../cli/index.js";\nimport { cfg } from "../config/config.js";`,
    [join("plugins", "sdlc", "dispatch", "d.ts")]: `import { a } from "../../../ai-runtime-adapter/platforms/platforms.js";`,
  };
  assert.deepEqual(layerViolations(files), [...[
    "ai-runtime-adapter/a -> ai-factory-core/events/bus",
    "ai-factory-core/c -> cli/index",
    "ai-factory-core/c -> config/config",
    "ai-factory-core/c -> mcp/dispatch/shared",
    "ai-factory-core/c -> plugins/sdlc/workflow/service",
  ].sort()]);
});

test("the plugin scanner allows ai-factory-core/client and type-only imports and reports every other ai-factory-core or adapter import once", () => {
  const files = {
    [join("plugins", "sdlc", "dispatch", "a.ts")]: [
      `import { c } from "../../../ai-factory-core/client.js";`,
      `import type { P } from "../../../ai-runtime-adapter/platforms/platforms.js";`,
      `import { run } from "../../../ai-runtime-adapter/runtime/local.js";`,
      `import { run2, type T } from "../../../ai-runtime-adapter/runtime/local.js";`,
      `export { e } from "../../../ai-factory-core/events/bus.js";`,
      `const m = await import("../../../ai-factory-core/usage/usage.js");`,
      `import { own } from "./b.js";`,
    ].join("\n"),
    [join("plugins", "sdlc", "stores", "b.ts")]: `import { sh } from "../../../shared/paths.js";`,
    [join("mcp", "x.ts")]: `import { run } from "../ai-runtime-adapter/runtime/local.js";`,
  };
  assert.deepEqual(pluginBelowImports(files), ["dispatch/a -> ai-runtime-adapter/runtime/local", "dispatch/a -> ai-factory-core/events/bus", "dispatch/a -> ai-factory-core/usage/usage"].sort());
});

test("the peer scanner reports a cross-folder import", () => {
  const files = {
    [join("plugins", "sdlc", "workflow", "a.ts")]: `import { x } from "../dispatch/b.js";`,
    [join("plugins", "sdlc", "dispatch", "b.ts")]: `const m = await import("../knowledge/c.js");`,
    [join("plugins", "sdlc", "knowledge", "c.ts")]: `import { y } from "../../../shared/d.js";`,
  };
  assert.deepEqual(peerViolations(files), ["plugins/sdlc/dispatch/b -> plugins/sdlc/knowledge/c", "plugins/sdlc/workflow/a -> plugins/sdlc/dispatch/b"]);
});
