import { writeFileSync, renameSync, mkdirSync, rmSync, statSync } from "node:fs";

const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

const BUSY_CODES = new Set(["EPERM", "EACCES", "EBUSY"]);
const RENAME_ATTEMPTS = 20;

export function renameWhenFree(from: string, to: string, rename: (from: string, to: string) => void = renameSync): void {
  for (let attempt = 1; ; attempt++) {
    try { rename(from, to); return; } catch (e: any) {
      if (!BUSY_CODES.has(e?.code) || attempt >= RENAME_ATTEMPTS) { rmSync(from, { force: true }); throw e; }
      sleep(10 + attempt * 10);
    }
  }
}

export function writeFileAtomic(file: string, data: string): void {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, data);
  renameWhenFree(tmp, file);
}

export function withFileLock<T>(file: string, fn: () => T, staleMs = 10_000, waitMs = 15_000): T {
  const lock = `${file}.lock`;
  const deadline = Date.now() + waitMs;
  for (;;) {
    try { mkdirSync(lock); break; } catch (e: any) {
      if (e?.code !== "EEXIST" && e?.code !== "EPERM" && e?.code !== "EACCES" && e?.code !== "EBUSY") throw e;
      try { if (Date.now() - statSync(lock).mtimeMs > staleMs) { rmSync(lock, { recursive: true, force: true }); continue; } } catch { continue; }
      if (Date.now() > deadline) throw new Error(`timed out waiting for lock ${lock}`);
      sleep(10 + Math.floor(Math.random() * 20));
    }
  }
  try { return fn(); } finally { rmSync(lock, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }); }
}
