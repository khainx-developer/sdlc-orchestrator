import { writeFileSync, renameSync, mkdirSync, rmSync, statSync } from "node:fs";

/** Write via a temp file and rename, so a reader (another process on the same shared folder) never sees a half-written file. */
export function writeFileAtomic(file: string, data: string): void {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, data);
  renameSync(tmp, file);
}

const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * Run `fn` while holding an exclusive lock on `file` (a `<file>.lock` directory; mkdir is atomic on local disks).
 * Serialises read-modify-write cycles between processes using the same folder. A lock older than `staleMs`
 * is taken to belong to a crashed process and is broken. It does not make a git-synced or network folder safe
 * across machines; that is still resolved by git.
 */
export function withFileLock<T>(file: string, fn: () => T, staleMs = 10_000, waitMs = 15_000): T {
  const lock = `${file}.lock`;
  const deadline = Date.now() + waitMs;
  for (;;) {
    try { mkdirSync(lock); break; } catch (e: any) {
      // Windows reports a lock folder that is still being deleted as EPERM, EACCES or EBUSY rather than EEXIST: wait and retry
      if (e?.code !== "EEXIST" && e?.code !== "EPERM" && e?.code !== "EACCES" && e?.code !== "EBUSY") throw e;
      try { if (Date.now() - statSync(lock).mtimeMs > staleMs) { rmSync(lock, { recursive: true, force: true }); continue; } } catch { continue; }
      if (Date.now() > deadline) throw new Error(`timed out waiting for lock ${lock}`);
      sleep(10 + Math.floor(Math.random() * 20));
    }
  }
  try { return fn(); } finally { rmSync(lock, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }); }
}
