import { checkProcess, processStartTimeAsync } from "../../../ai-factory-core/client.js";

let startedAt: string | undefined;
let asked = false;

export function ownerStamp(): { owner_pid: number; owner_started_at?: string } {
  if (!asked) {
    asked = true;
    void processStartTimeAsync(process.pid).then((t) => { startedAt = t ?? undefined; });
  }
  return { owner_pid: process.pid, ...(startedAt ? { owner_started_at: startedAt } : {}) };
}

export function ownedElsewhere(m: { owner_pid?: number; owner_started_at?: string }): boolean {
  return !!m.owner_pid && m.owner_pid !== process.pid && checkProcess(m.owner_pid, m.owner_started_at) === "alive";
}
