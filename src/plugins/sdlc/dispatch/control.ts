import { writeDispatchRecord, readDispatchMeta, isRunning, type DispatchMeta } from "../stores/dispatch-store.js";
import { PLUGIN_ID } from "../stores/dispatch-record.js";
import { readVerifyState, updateVerifyState, effectiveStatus, expiredDeadline, openHandover } from "../stores/verify-state.js";
import { loadConfig } from "../../../config/config.js";
import { redactSecrets } from "../../../config/redact.js";
import { localRuntime, killTree, checkProcess, executionEvents } from "../../../ai-factory-core/client.js";

import { running, waiting } from "./live-dispatches.js";

const save = writeDispatchRecord;

export function stopStartCommand(id: string) {
  let state = null;
  try { state = readVerifyState(id); } catch { return; }
  const pid = state?.start_pid;
  if (!pid) return;
  try { updateVerifyState(id, (s) => { delete s.start_pid; delete s.start_pid_started_at; }); } catch { /* the kill below still runs */ }
  if (process.platform === "win32") { if (checkProcess(pid, state?.start_pid_started_at) === "alive") killTree(pid); return; }
  try { process.kill(-pid, "SIGKILL"); } catch { killTree(pid); }
}

export function cancelDispatch(requested: string, reason = "cancelled by user"): DispatchMeta {
  const m = readDispatchMeta(requested);
  const id = m.dispatch_id;
  if (!isRunning(m.status)) return m;
  const live = running.get(id);
  waiting.get(id)?.(reason);
  executionEvents.publish({ name: "execution.cancelled", executionId: id, worker: { platform: m.platform, model: m.model }, status: "cancelled", metadata: { ...m.request_metadata, plugin_id: m.plugin_id ?? PLUGIN_ID, project_root: m.project_root, task_id: m.task_id, kind: m.kind } });
  if (live) { live.meta.error = reason; live.runtime.kill(live.pid); return getDispatch(m.dispatch_id); } // the close handler finishes the record
  const who = m.pid ? checkProcess(m.pid, m.pid_started_at) : "dead";
  if (who === "alive") killTree(m.pid);
  m.status = "failed"; m.error = reason; m.finished_at = new Date().toISOString(); save(m);
  if (m.kind === "verify") stopStartCommand(id);
  return m;
}

function staleWithoutProcess(m: DispatchMeta): boolean {
  const graceMs = (loadConfig().dispatch_timeout_minutes + 1) * 60_000;
  return Date.now() - Date.parse(m.started_at) > graceMs;
}

export function getDispatch(requested: string): DispatchMeta {
  const m = readDispatchMeta(requested);
  const id = m.dispatch_id;
  if (m.queued && m.status === "in-flight" && !waiting.has(id)) {
    m.status = "failed"; m.error = "lost while queued: the dispatch server restarted before a place came free"; m.finished_at = new Date().toISOString(); save(m);
  }
  if (isRunning(m.status) && m.pid && !running.has(id)) { // sessions this process started finish via their own close handler
    const who = checkProcess(m.pid, m.pid_started_at);
    if (who !== "alive") { // owning process is gone and never wrote a result (e.g. the server restarted mid-run), or its pid now belongs to another process
      m.status = "failed";
      m.error = who === "reused" ? `process lost: pid ${m.pid} now belongs to a different process (the pid was reused), so the session is gone` : "process lost: dispatch server restarted or child died before reporting";
      m.finished_at = new Date().toISOString(); save(m);
      if (m.kind === "verify") stopStartCommand(id);
    }
  }
  if (m.status === "in-flight" && !m.pid && !m.queued && !running.has(id) && !waiting.has(id) && staleWithoutProcess(m)) {
    m.status = "failed"; m.error = "process lost: the dispatch never started a process (the dispatch server stopped while it was being set up)"; m.finished_at = new Date().toISOString(); save(m);
    if (m.kind === "verify") stopStartCommand(id);
  }
  if (m.kind === "verify" && isRunning(m.status)) overlayVerify(m, id);
  if (m.status === "in-flight") {
    const now = Date.now();
    const quietFor = Math.round((now - Date.parse(m.last_activity_at ?? m.started_at)) / 1000);
    (m as any).elapsed_seconds = Math.round((now - Date.parse(m.started_at)) / 1000);
    (m as any).quiet_seconds = quietFor; // 0 output is normal for some CLIs (they print once at the end), so this is a hint, not proof of a hang
  }
  return m;
}

function overlayVerify(m: DispatchMeta, id: string) {
  let state = null;
  try { state = readVerifyState(id); } catch { /* an unreadable file is read again on the next poll */ }
  const expired = expiredDeadline(m, state, Date.now());
  if (expired) {
    const live = running.get(id);
    (live?.runtime ?? localRuntime).kill(m.pid);
    m.status = "failed";
    m.error = redactSecrets(expired).text;
    if (live) { live.meta.error = m.error; return; }
    m.finished_at = new Date().toISOString();
    save(m);
    stopStartCommand(id);
    return;
  }
  m.status = effectiveStatus(m, state);
  const open = state ? openHandover(state) : null;
  if (open) { m.waiting_reason = redactSecrets(open.reason).text; m.waiting_since = open.requested_at; }
}
