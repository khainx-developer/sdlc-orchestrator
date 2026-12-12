import { executionEvents, type EventBus, type ExecutionEvent } from "../../../ai-factory-core/events/bus.js";
import { checkHooks, fireHooks } from "../stores/hooks.js";

const ctxOf = (e: ExecutionEvent) => ({
  project_root: String(e.metadata.project_root),
  task_id: e.metadata.task_id as string | undefined,
  stage: e.metadata.kind as string | undefined,
  platform: e.worker.platform,
});

export function subscribeHooks(bus: EventBus): () => void {
  const offQueued = bus.subscribe("execution.queued", (e) => { checkHooks("pre_dispatch", ctxOf(e)); });
  const finished = (e: ExecutionEvent) => { void fireHooks("post_dispatch", { ...ctxOf(e), dispatch_id: e.executionId, status: e.status, exit_code: e.exitCode }); };
  const offDone = bus.subscribe("execution.completed", finished);
  const offFailed = bus.subscribe("execution.failed", finished);
  return () => { offQueued(); offDone(); offFailed(); };
}

let installed = false;
export function installHookSubscriber(): void {
  if (installed) return;
  installed = true;
  subscribeHooks(executionEvents);
}
