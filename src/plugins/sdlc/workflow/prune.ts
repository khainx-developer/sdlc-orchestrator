import { existsSync } from "node:fs";
import { join } from "node:path";
import { dataDir } from "../../../shared/paths.js";
import { pruneDispatches } from "../stores/dispatch-store.js";
import { Workflow } from "./service.js";

export function pruneDispatchesKeepingRunUsage(days: number, dryRun = false) {
  return pruneDispatches(days, dryRun, (records) => {
    const file = join(dataDir(), "workflow.db");
    if (!existsSync(file)) return;
    const wf = new Workflow(file);
    try { wf.autonomy.keepUsageOfPrunedDispatches(records); } finally { wf.db.close(); }
  });
}
