import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, writeFileSync, linkSync, unlinkSync } from "node:fs";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { dataDir, normRoot } from "../../../shared/paths.js";
import { loadConfig, redactSettings } from "../../../config/config.js";
import { DEFAULT_DENY_READ } from "../../../ai-runtime-adapter/restrictions/restrictions.js";
import { restrictionsFor } from "../../../config/restrictions.js";
import { redactSecrets } from "../../../config/redact.js";
import { slugFor } from "./learnings.js";

const MAX_SOURCE_FILES = 12;
const MAX_SOURCE_FILE_BYTES = 256 * 1024;
const MAX_SOURCE_TOTAL_BYTES = 1024 * 1024;
const SECRET_LIKE_NAME = /(password|passwd|secret|credential|private[-_.]?key|token)/i;
const SECRET_FILE_EXTENSIONS = new Set([".pem", ".key", ".pfx", ".p12", ".p7b", ".p7c", ".p8", ".jks", ".keystore"]);

export interface KnowledgeDocument {
  path: string;
  size: number;
  updatedAt: string;
}

export function knowledgeSlug(projectRoot: string): string {
  const root = normRoot(projectRoot);
  const configured = Object.entries(loadConfig().projects ?? {}).find(([path]) => normRoot(path) === root)?.[1]?.slug;
  if (configured) return slugFor(root);

  const remote = gitRemote(root);
  if (!remote) return slugFor(root);
  const normalized = normalizeRemote(remote);
  const name = normalized.split("/").pop() ?? "repo";
  const base = name.replace(/[^a-z0-9._-]+/g, "-") || "repo";
  return `${base}-${createHash("sha1").update(normalized).digest("hex").slice(0, 6)}`;
}

export function knowledgeDirectory(projectRoot: string): string {
  return join(dataDir(), "knowledge", knowledgeSlug(projectRoot));
}

export function listKnowledgeDocuments(projectRoot: string): { root: string; documents: KnowledgeDocument[] } {
  const root = knowledgeRoot(projectRoot, false);
  if (!root) return { root: knowledgeDirectory(projectRoot), documents: [] };
  const documents: KnowledgeDocument[] = [];
  const visit = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const file = join(directory, entry.name);
      if (entry.isSymbolicLink()) throw new Error(`Symbolic links are not allowed in project knowledge: ${file}`);
      if (entry.isDirectory()) visit(file);
      else if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) {
        const info = lstatSync(file);
        documents.push({
          path: relative(root, file).split("\\").join("/"),
          size: info.size,
          updatedAt: info.mtime.toISOString(),
        });
      }
    }
  };
  visit(root);
  documents.sort((left, right) => left.path.localeCompare(right.path));
  return { root, documents };
}

export function readKnowledgeDocument(projectRoot: string, relativePath: string): { path: string; content: string } {
  const normalized = normalizeDocumentPath(relativePath);
  const root = knowledgeRoot(projectRoot, false);
  if (!root) throw new Error(`Project knowledge directory does not exist: ${knowledgeDirectory(projectRoot)}`);
  const file = resolveUnderRoot(root, normalized, false);
  if (!lstatSync(file).isFile()) throw new Error(`Project knowledge document is not a file: ${normalized}`);
  return { path: normalized, content: readFileSync(file, "utf8") };
}

export function writeKnowledgeDocument(
  projectRoot: string,
  relativePath: string,
  content: string,
  overwrite = false,
): KnowledgeDocument {
  if (!content.trim()) throw new Error("Document content must not be empty");
  const normalized = normalizeDocumentPath(relativePath);
  const root = knowledgeRoot(projectRoot, true)!;
  const file = resolveUnderRoot(root, normalized, true);
  if (existsSync(file)) {
    if (lstatSync(file).isSymbolicLink()) throw new Error(`Symbolic links are not allowed in project knowledge: ${file}`);
    if (!lstatSync(file).isFile()) throw new Error(`Project knowledge path is not a file: ${normalized}`);
    if (!overwrite) throw new Error(`Document already exists: ${normalized}; set overwrite=true only after the user approves replacement`);
  }

  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, content, { encoding: "utf8", flag: "wx" });
    if (overwrite) renameSync(temporary, file);
    else {
      linkSync(temporary, file);
      unlinkSync(temporary);
    }
  } finally {
    if (existsSync(temporary)) unlinkSync(temporary);
  }
  const info = lstatSync(file);
  return { path: normalized, size: info.size, updatedAt: info.mtime.toISOString() };
}

export function deleteKnowledgeDocument(projectRoot: string, relativePath: string): { path: string; deleted: true } {
  const normalized = normalizeDocumentPath(relativePath);
  const root = knowledgeRoot(projectRoot, false);
  if (!root) throw new Error(`Project knowledge directory does not exist: ${knowledgeDirectory(projectRoot)}`);
  const file = resolveUnderRoot(root, normalized, false);
  if (!existsSync(file)) throw new Error(`Document does not exist: ${normalized}`);
  if (!lstatSync(file).isFile()) throw new Error(`Project knowledge path is not a file: ${normalized}`);
  unlinkSync(file);
  return { path: normalized, deleted: true };
}

export function readProjectSourceFiles(projectRoot: string, relativePaths: string[]): {
  files: { path: string; content: string; redacted: Record<string, number> }[];
} {
  if (!relativePaths.length || relativePaths.length > MAX_SOURCE_FILES) {
    throw new Error(`Provide between 1 and ${MAX_SOURCE_FILES} explicitly named source files`);
  }
  const root = realpathSync(resolve(projectRoot));
  const restrictions = [...DEFAULT_DENY_READ, ...restrictionsFor(projectRoot).deny_read, "local.settings.json"];
  const redactExtra = redactSettings(projectRoot).redact_extra;
  const files: { path: string; content: string; redacted: Record<string, number> }[] = [];
  let totalBytes = 0;
  for (const input of [...new Set(relativePaths)]) {
    const normalized = normalizeSourcePath(input);
    if (isDeniedSource(normalized, restrictions)) {
      throw new Error(`Reading this source path is not allowed: ${normalized}`);
    }
    const file = resolveUnderRoot(root, normalized, false);
    const info = lstatSync(file);
    if (!info.isFile()) throw new Error(`Source path is not a file: ${normalized}`);
    if (info.size > MAX_SOURCE_FILE_BYTES) throw new Error(`Source file exceeds the ${MAX_SOURCE_FILE_BYTES} byte limit: ${normalized}`);
    totalBytes += info.size;
    if (totalBytes > MAX_SOURCE_TOTAL_BYTES) throw new Error(`Selected source files exceed the ${MAX_SOURCE_TOTAL_BYTES} byte total limit`);

    const bytes = readFileSync(file);
    if (bytes.includes(0)) throw new Error(`Binary source files cannot be read: ${normalized}`);
    const text = bytes.toString("utf8");
    const fullRedaction = redactSecrets(text, redactExtra);
    if (fullRedaction.counts["private-key"]) throw new Error(`Source file contains private-key material and cannot be read: ${normalized}`);
    const counts: Record<string, number> = {};
    const content = text.split(/\r?\n/).map((line, index) => {
      const redacted = redactSecrets(line, redactExtra);
      for (const [kind, count] of Object.entries(redacted.counts)) counts[kind] = (counts[kind] ?? 0) + count;
      return `${index + 1}: ${redacted.text}`;
    }).join("\n");
    files.push({ path: normalized, content, redacted: counts });
  }
  return { files };
}

function knowledgeRoot(projectRoot: string, create: boolean): string | undefined {
  const dataRoot = realpathSync(resolve(dataDir()));
  const slug = knowledgeSlug(projectRoot);
  let current = dataRoot;
  for (const segment of ["knowledge", slug]) {
    current = join(current, segment);
    if (existsSync(current)) {
      const info = lstatSync(current);
      if (info.isSymbolicLink()) throw new Error(`Symbolic links are not allowed in project knowledge: ${current}`);
      if (!info.isDirectory()) throw new Error(`Project knowledge path is not a directory: ${current}`);
    } else if (create) {
      mkdirSync(current);
    } else {
      return undefined;
    }
  }
  return realpathSync(current);
}

function resolveUnderRoot(root: string, relativePath: string, createParents: boolean): string {
  const segments = relativePath.split("/");
  const target = resolve(root, ...segments);
  if (isOutsideRoot(relative(root, target))) throw new Error("Path escapes its allowed root");
  let current = root;
  for (const segment of segments.slice(0, -1)) {
    current = join(current, segment);
    if (existsSync(current)) {
      const info = lstatSync(current);
      if (info.isSymbolicLink()) throw new Error(`Symbolic links are not allowed in project knowledge: ${current}`);
      if (!info.isDirectory()) throw new Error(`Path component is not a directory: ${current}`);
    } else if (createParents) {
      mkdirSync(current);
    } else {
      throw new Error(`Document does not exist: ${relativePath}`);
    }
  }
  if (existsSync(target) && lstatSync(target).isSymbolicLink()) {
    throw new Error(`Symbolic links are not allowed in project knowledge: ${target}`);
  }
  const rootReal = realpathSync(root);
  if (existsSync(dirname(target)) && isOutsideRoot(relative(rootReal, realpathSync(dirname(target))))) {
    throw new Error("Path escapes its allowed root");
  }
  return target;
}

function normalizeDocumentPath(path: string): string {
  const normalized = normalizeRelativePath(path);
  if (!normalized.toLowerCase().endsWith(".md")) throw new Error("Only Markdown project-knowledge documents are supported");
  return normalized;
}

function normalizeSourcePath(path: string): string {
  const normalized = normalizeRelativePath(path);
  if (normalized.split("/").some((segment) => segment === ".git")) throw new Error("Git metadata is not a project source");
  if (normalized.includes("*") || normalized.includes("?")) throw new Error("Source paths must name files exactly; globs are not supported");
  if (SECRET_FILE_EXTENSIONS.has(extname(normalized).toLowerCase())) throw new Error(`Secret/key files cannot be read: ${normalized}`);
  return normalized;
}

function normalizeRelativePath(path: string): string {
  if (!path || path.includes("\0")) throw new Error("Path must not be empty");
  const normalized = path.replaceAll("\\", "/");
  if (normalized.startsWith("/") || /^[a-zA-Z]:/.test(normalized)) throw new Error("Path must be relative to its allowed root");
  const segments = normalized.split("/");
  if (segments.some((segment) => !segment || segment === "." || segment === "..")) {
    throw new Error("Path must not contain empty, dot, or traversal segments");
  }
  return normalized;
}

function isDeniedSource(path: string, patterns: string[]): boolean {
  const name = basename(path);
  if (SECRET_LIKE_NAME.test(name)) return true;
  return patterns.some((pattern) => {
    const normalized = pattern.replaceAll("\\", "/");
    const candidate = normalized.includes("/") ? path : name;
    return globToRegex(normalized).test(candidate);
  });
}

function globToRegex(pattern: string): RegExp {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*\//g, "\u0001")
    .replace(/\*\*/g, "\u0000")
    .replace(/\*/g, "[^/]*")
    .replace(/\?/g, "[^/]")
    .replace(/\u0001/g, "(?:.*/)?")
    .replace(/\u0000/g, ".*");
  return new RegExp(`^${escaped}$`, "i");
}

function gitRemote(root: string): string | null {
  try {
    return execFileSync("git", ["remote", "get-url", "origin"], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    }).trim() || null;
  } catch {
    return null;
  }
}

function normalizeRemote(url: string): string {
  let value = url.trim().replace(/\.git$/i, "");
  const scp = value.match(/^[^@/\s]+@([^:/\s]+):(.+)$/);
  if (scp) value = `${scp[1]}/${scp[2]}`;
  else value = value.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").replace(/^[^/@]+@/, "");
  return value.replace(/\/+$/, "").toLowerCase();
}

function isOutsideRoot(path: string): boolean {
  return isAbsolute(path) || path === ".." || path.startsWith(`..${sep}`);
}
