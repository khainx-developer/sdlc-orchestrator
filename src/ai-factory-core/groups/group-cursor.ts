import { existsSync, readFileSync, renameSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { dataDir } from "../../shared/paths.js";

const file = () => join(dataDir(), "group-cursors.json");

function read(): Record<string, number> {
  try { return existsSync(file()) ? JSON.parse(readFileSync(file(), "utf8")) : {}; } catch { return {}; }
}

export function nextGroupStart(name: string, size: number): number {
  if (size <= 1) return 0;
  const all = read();
  const n = Number.isInteger(all[name]) && all[name] >= 0 ? all[name] : 0;
  all[name] = (n + 1) % size;
  const tmp = `${file()}.${process.pid}.tmp`;
  mkdirSync(dirname(file()), { recursive: true });
  writeFileSync(tmp, JSON.stringify(all));
  renameSync(tmp, file());
  return n % size;
}
