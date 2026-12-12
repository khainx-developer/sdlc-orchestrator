export type ExecutionEventName = "execution.queued" | "execution.started" | "execution.completed" | "execution.failed" | "execution.cancelled";

export interface ExecutionEvent {
  name: ExecutionEventName;
  executionId?: string;
  worker: { platform: string; model?: string };
  status?: string;
  exitCode?: number | null;
  metadata: Record<string, unknown>;
}

export type ExecutionHandler = (event: ExecutionEvent) => void;

export class EventBus {
  private handlers = new Map<ExecutionEventName | "*", Set<ExecutionHandler>>();

  subscribe(name: ExecutionEventName | "*", handler: ExecutionHandler): () => void {
    const set = this.handlers.get(name) ?? new Set<ExecutionHandler>();
    set.add(handler);
    this.handlers.set(name, set);
    return () => { set.delete(handler); };
  }

  publish(event: ExecutionEvent): void {
    const refusable = event.name === "execution.queued";
    for (const h of [...(this.handlers.get(event.name) ?? []), ...(this.handlers.get("*") ?? [])]) {
      if (refusable) h(event);
      else { try { h(event); } catch { continue; } }
    }
  }
}

export const executionEvents = new EventBus();
