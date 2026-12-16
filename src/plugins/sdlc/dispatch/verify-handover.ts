import { createHash, timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { redactSecrets } from "../../../config/redact.js";
import { isRunning, readDispatchMeta, type DispatchMeta } from "../stores/dispatch-store.js";
import { openHandover, readVerifyState, updateVerifyState, verifyFile, type VerifyState } from "../stores/verify-state.js";

export type Actor = string;

const DEVELOPER_ONLY = "only the developer can signal done, with `sdlc-orchestrator verify done <dispatch-id>`";
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const oneLine = (s: string, max: number) => redactSecrets(s).text.replace(/\s+/g, " ").trim().slice(0, max);
export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

function requireDeveloper(actor: Actor) {
  if (actor !== "developer") throw new Error(DEVELOPER_ONLY);
}

function liveSession(id: string): DispatchMeta {
  let m: DispatchMeta;
  try { m = readDispatchMeta(id); } catch { throw new Error(`no verify session ${id}`); }
  if (m.kind !== "verify" || !existsSync(verifyFile(id))) throw new Error(`dispatch ${id} is not a verify session`);
  if (!isRunning(m.status)) throw new Error(`verify session ${id} is not running`);
  return m;
}

function requireKey(id: string, key: string): VerifyState {
  const s = readVerifyState(id);
  const a = Buffer.from(sha256(String(key ?? "")), "hex");
  const b = Buffer.from(s?.key_sha256 ?? "", "hex");
  if (!s || a.length !== b.length || !timingSafeEqual(a, b)) throw new Error("wrong session key");
  return s;
}

export const HANDOVER_REPOLL_MS = 120_000;

export function requestHandover(id: string, key: string, reason: string): { handover: number } {
  requireKey(id, key);
  liveSession(id);
  const text = oneLine(reason ?? "", 300);
  if (!text) throw new Error("a handover needs a reason");
  let n = 0;
  updateVerifyState(id, (s) => {
    const open = openHandover(s);
    if (open && open.reason === text) { n = open.n; return; }
    if (open) throw new Error("a handover is already open: wait for the developer to finish it");
    const last = s.handovers[s.handovers.length - 1];
    if (last && last.outcome === "done" && last.reason === text && Date.now() - Date.parse(last.done_at ?? "") < HANDOVER_REPOLL_MS) { n = last.n; return; }
    n = s.handovers.length + 1;
    s.handovers.push({ n, reason: text, requested_at: new Date().toISOString(), outcome: "open" });
  });
  return { handover: n };
}

export async function awaitHandover(id: string, key: string, n: number, maxMs: number): Promise<{ state: "done" | "still_waiting" | "timed_out" | "cancelled"; note?: string }> {
  const end = Date.now() + maxMs;
  for (;;) {
    const s = requireKey(id, key);
    const h = s.handovers.find((x) => x.n === n);
    if (!h) throw new Error(`no handover ${n}`);
    if (h.outcome !== "open") return { state: h.outcome, note: h.note };
    let running = true;
    try { running = isRunning(readDispatchMeta(id).status); } catch { running = false; }
    if (!running) return { state: "cancelled" };
    if (Date.now() >= end) return { state: "still_waiting" };
    await sleep(Math.min(50, Math.max(1, end - Date.now())));
  }
}

export async function checkpoint(id: string, key: string, maxMs: number): Promise<{ state: "go" | "still_paused" | "stop" }> {
  const end = Date.now() + maxMs;
  for (;;) {
    const s = requireKey(id, key);
    let running = true;
    try { running = isRunning(readDispatchMeta(id).status); } catch { running = false; }
    if (!running) return { state: "stop" };
    if (!s.paused) return { state: "go" };
    if (Date.now() >= end) return { state: "still_paused" };
    await sleep(Math.min(50, Math.max(1, end - Date.now())));
  }
}

export function signalHandoverDone(id: string, actor: Actor, note?: string): void {
  requireDeveloper(actor);
  liveSession(id);
  updateVerifyState(id, (s) => {
    const open = openHandover(s);
    if (!open) throw new Error("no open handover to finish");
    open.outcome = "done";
    open.done_at = new Date().toISOString();
    if (note) open.note = oneLine(note, 300);
  });
}

export function pauseVerify(id: string, actor: Actor): void {
  requireDeveloper(actor);
  liveSession(id);
  updateVerifyState(id, (s) => {
    if (openHandover(s)) throw new Error("the session is waiting for the developer; finish the handover with `sdlc-orchestrator verify done` instead of pausing");
    if (s.paused) throw new Error("the session is already paused");
    s.paused = true;
    s.paused_at = new Date().toISOString();
  });
}

export function resumeVerify(id: string, actor: Actor): void {
  requireDeveloper(actor);
  liveSession(id);
  updateVerifyState(id, (s) => {
    if (!s.paused) throw new Error("the session is not paused");
    s.waited_ms += Math.max(0, Date.now() - Date.parse(s.paused_at ?? new Date().toISOString()));
    s.paused = false;
  });
}

