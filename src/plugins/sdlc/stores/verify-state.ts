import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { dataDir, repoKey } from "../../../shared/paths.js";
import { writeFileAtomic, withFileLock } from "../../../shared/fs-safe.js";
import { dispatchDir, type DispatchMeta, type DispatchStatus } from "./dispatch-store.js";

export type HandoverOutcome = "open" | "done" | "timed_out" | "cancelled";

export interface Handover {
  n: number;
  reason: string;
  requested_at: string;
  done_at?: string;
  note?: string;
  outcome: HandoverOutcome;
}

export interface VerifyState {
  key_sha256: string;
  handovers: Handover[];
  paused: boolean;
  paused_at?: string;
  waited_ms: number;
  start_pid?: number;
  start_pid_started_at?: string;
}

export const verifyFile = (dispatchId: string) => join(dispatchDir(dispatchId), "verify.json");

export const evidenceDir = (taskId: string, dispatchId: string) =>
  join(dataDir(), "evidence", taskId.replace(/[^A-Za-z0-9._-]/g, "_"), dispatchId);

export const profileDir = (projectRoot: string) => join(dataDir(), "verify-profiles", repoKey(projectRoot));

export function ensureProfileDir(projectRoot: string): string {
  const dir = profileDir(projectRoot);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

function readOnce(dispatchId: string): VerifyState | null | undefined {
  const file = verifyFile(dispatchId);
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, "utf8")) as VerifyState;
  } catch {
    return undefined;
  }
}

export function readVerifyState(dispatchId: string): VerifyState | null {
  let s = readOnce(dispatchId);
  if (s === undefined) s = readOnce(dispatchId);
  if (s === undefined) throw new Error(`could not read ${verifyFile(dispatchId)}`);
  return s;
}

const emptyState = (): VerifyState => ({ key_sha256: "", handovers: [], paused: false, waited_ms: 0 });

export function updateVerifyState(dispatchId: string, fn: (s: VerifyState) => void): VerifyState {
  const file = verifyFile(dispatchId);
  return withFileLock(file, () => {
    let s = readOnce(dispatchId);
    if (s === undefined) s = readOnce(dispatchId);
    if (s === undefined) throw new Error(`could not read ${file}`);
    const state = s ?? emptyState();
    fn(state);
    writeFileAtomic(file, JSON.stringify(state));
    return state;
  });
}

export const openHandover = (s: VerifyState): Handover | null =>
  s.handovers.find((h) => h.outcome === "open") ?? null;

export function effectiveStatus(meta: DispatchMeta, s: VerifyState | null): DispatchStatus {
  if (meta.status === "completed" || meta.status === "failed") return meta.status;
  if (openHandover(s ?? { key_sha256: "", handovers: [], paused: false, waited_ms: 0 })) return "waiting_for_developer";
  if (s?.paused) return "paused";
  return meta.status;
}

export function expiredDeadline(meta: DispatchMeta, s: VerifyState | null, nowMs: number): string | null {
  const mins = meta.verify?.handover_timeout_minutes;
  if (!mins || !s) return null;
  const limitMs = mins * 60_000;
  const open = openHandover(s);
  if (open) {
    const t = Date.parse(open.requested_at);
    if (Number.isFinite(t) && nowMs - t > limitMs)
      return `handover timed out after ${mins} min waiting for the developer: "${open.reason}"`;
  }
  if (s.paused && s.paused_at) {
    const t = Date.parse(s.paused_at);
    if (Number.isFinite(t) && nowMs - t > limitMs) return "paused too long";
  }
  return null;
}