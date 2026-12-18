export function attempt<T>(fn: () => T): T | undefined {
  try { return fn(); } catch { return undefined; }
}

export function attemptOr<T>(fn: () => T, fallback: T): T {
  try { return fn(); } catch { return fallback; }
}

export async function attemptAsync<T>(fn: () => Promise<T>): Promise<T | undefined> {
  try { return await fn(); } catch { return undefined; }
}

export function succeeded(fn: () => unknown): boolean {
  try { fn(); return true; } catch { return false; }
}

export async function succeededAsync(fn: () => Promise<unknown>): Promise<boolean> {
  try { await fn(); return true; } catch { return false; }
}
