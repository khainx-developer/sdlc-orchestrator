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

const BELOW_ENGINE = ["workflow", "dispatch", "knowledge", "stores", "evals"];

export function engineImporters(files: Record<string, string>): string[] {
  return edges(files)
    .filter((e) => e.from.startsWith("plugins/") && BELOW_ENGINE.includes(areaOf(e.from)) && e.to.startsWith("plugins/") && areaOf(e.to) === "engine")
    .map((e) => `${e.from} -> ${e.to}`)
    .sort();
}

export function engineCouplings(files: Record<string, string>): string[] {
  return edges(files)
    .filter((e) => e.from.startsWith("plugins/") && areaOf(e.from) === "engine" && e.from !== "plugins/sdlc/engine/wire" && e.to.startsWith("plugins/") && PEERS.includes(areaOf(e.to)))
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

const CLI_MAX_LINES = 200;
const WORKFLOW_MAX_LINES = 400;
const FS_WRITERS = /\b(writeFileSync|appendFileSync|mkdirSync|renameSync|rmSync|copyFileSync|writeFile|appendFile|mkdir|rename|rm|copyFile)\b/;

export function cliImporters(files: Record<string, string>, module: RegExp): string[] {
  return Object.entries(files)
    .map(([f, t]) => [unix(f).replace(/\.ts$/, ""), t] as const)
    .filter(([f, t]) => f.startsWith("cli/") && module.test(t))
    .map(([f]) => f.slice("cli/".length))
    .sort();
}

export function cliFsWriters(files: Record<string, string>): string[] {
  return Object.entries(files)
    .map(([f, t]) => [unix(f).replace(/\.ts$/, ""), t] as const)
    .filter(([f, t]) => f.startsWith("cli/") && /from\s+["']node:fs(?:\/promises)?["']/.test(t) && [...t.matchAll(/import\s*\{([^}]*)\}\s*from\s*["']node:fs(?:\/promises)?["']/g)].some((m) => FS_WRITERS.test(m[1])))
    .map(([f]) => f.slice("cli/".length))
    .sort();
}

export function mcpBlockBodies(files: Record<string, string>): string[] {
  return Object.entries(files)
    .map(([f, t]) => [unix(f).replace(/\.ts$/, ""), t] as const)
    .filter(([f, t]) => f.startsWith("mcp/") && /\brun\(\s*(?:async\s*)?\(\)\s*=>\s*\{/.test(t))
    .map(([f]) => f.slice("mcp/".length))
    .sort();
}

export function longFiles(files: Record<string, string>, folder: string, max: number): string[] {
  return Object.entries(files)
    .map(([f, t]) => [unix(f).replace(/\.ts$/, ""), t.split("\n").length] as const)
    .filter(([f, n]) => f.startsWith(folder) && n > max)
    .map(([f, n]) => `${f.slice(folder.length)} (${n} lines)`)
    .sort();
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
  "workflow/tasks",
];

const KNOWN_PLUGIN_BELOW_IMPORTS: string[] = [];

test("workflow, dispatch and knowledge do not import each other beyond the known list", () => {
  assert.deepEqual(peerViolations(load()), KNOWN_PEER_IMPORTS);
});

test("workflow, dispatch, knowledge, stores and evals never import the engine that composes them", () => {
  assert.deepEqual(engineImporters(load()), []);
});

test("inside the engine only wire.ts touches workflow, dispatch or knowledge; the rest uses its own ports", () => {
  assert.deepEqual(engineCouplings(load()), []);
});

test("the engine scanners report an import from below and a coupling outside wire.ts, and nothing else", () => {
  const files = {
    [join("plugins", "sdlc", "workflow", "a.ts")]: `import { e } from "../engine/engine.js";`,
    [join("plugins", "sdlc", "stores", "b.ts")]: `import { e } from "../engine/wire.js";`,
    [join("plugins", "sdlc", "autopilot", "c.ts")]: `import { e } from "../engine/wire.js";`,
    [join("plugins", "sdlc", "engine", "engine.ts")]: `import { w } from "../workflow/service.js";\nimport { r } from "../../../config/redact.js";\nimport { p } from "./ports.js";`,
    [join("plugins", "sdlc", "engine", "wire.ts")]: `import { w } from "../workflow/service.js";\nimport { d } from "../dispatch/runner.js";`,
    [join("mcp", "workflow", "d.ts")]: `import { e } from "../../plugins/sdlc/engine/wire.js";`,
  };
  assert.deepEqual(engineImporters(files), ["plugins/sdlc/stores/b -> plugins/sdlc/engine/wire", "plugins/sdlc/workflow/a -> plugins/sdlc/engine/engine"]);
  assert.deepEqual(engineCouplings(files), ["plugins/sdlc/engine/engine -> plugins/sdlc/workflow/service"]);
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

test("a plugin reaches Core and the ai-runtime-adapter only through ai-factory-core/client and type imports", () => {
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

const KNOWN_CLI_CHILD_PROCESS_IMPORTERS = ["commands/install", "commands/ui"];
const KNOWN_CLI_FS_IMPORTERS = ["commands/knowledge", "commands/setup", "commands/ui"];

test("the CLI writes no files itself: a write goes through a domain or config-edit", () => {
  assert.deepEqual(cliFsWriters(load()), []);
});

test("the CLI imports node:child_process only in the known list, which may only shrink", () => {
  assert.deepEqual(cliImporters(load(), /["'](?:node:)?child_process["']/), KNOWN_CLI_CHILD_PROCESS_IMPORTERS);
});

test("the CLI imports node:fs only in the known list, which may only shrink", () => {
  assert.deepEqual(cliImporters(load(), /["']node:fs(?:\/promises)?["']/), KNOWN_CLI_FS_IMPORTERS);
});

test(`no CLI file is longer than ${CLI_MAX_LINES} lines`, () => {
  assert.deepEqual(longFiles(load(), "cli/", CLI_MAX_LINES), []);
});

test("the CLI scanners report a writer, a child_process importer and a long file, and nothing outside cli", () => {
  const files = {
    [join("cli", "commands", "a.ts")]: `import { readFileSync, writeFileSync } from "node:fs";`,
    [join("cli", "commands", "b.ts")]: `import { existsSync } from "node:fs";\nimport { spawnSync } from "node:child_process";`,
    [join("cli", "commands", "c.ts")]: "x\n".repeat(5),
    [join("plugins", "sdlc", "stores", "d.ts")]: `import { writeFileSync } from "node:fs";\nimport { x } from "child_process";`,
  };
  assert.deepEqual(cliFsWriters(files), ["commands/a"]);
  assert.deepEqual(cliImporters(files, /["'](?:node:)?child_process["']/), ["commands/b"]);
  assert.deepEqual(longFiles(files, "cli/", 3), ["commands/c (6 lines)"]);
});

test(`no workflow file is longer than ${WORKFLOW_MAX_LINES} lines`, () => {
  assert.deepEqual(longFiles(load(), "plugins/sdlc/workflow/", WORKFLOW_MAX_LINES), []);
});

const KNOWN_MCP_BLOCK_BODIES = ["dispatch/session-tools"];

test("an MCP tool body is one expression, not a block: logic goes into a domain; the known list may only shrink", () => {
  assert.deepEqual(mcpBlockBodies(load()), KNOWN_MCP_BLOCK_BODIES);
});

test("the MCP scanner reports a block body and ignores an expression body and files outside mcp", () => {
  const files = {
    [join("mcp", "workflow", "a.ts")]: `server.tool("x", "d", {}, (a) => run(() => { const g = 1; return g; }));`,
    [join("mcp", "workflow", "b.ts")]: `server.tool("x", "d", {}, (a) => run(async () => { await f(); }));`,
    [join("mcp", "workflow", "c.ts")]: `server.tool("x", "d", {}, (a) => run(() => wf.thing(a.id)));`,
    [join("cli", "d.ts")]: `run(() => { x(); });`,
  };
  assert.deepEqual(mcpBlockBodies(files), ["workflow/a", "workflow/b"]);
});
