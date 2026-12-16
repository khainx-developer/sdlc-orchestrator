import { usageSummary } from "./usage.js";
import { budgetStatus } from "./budget.js";

export function usageReport(a: { task_id?: string; project_root?: string; days?: number }) {
  return { ...usageSummary({ taskId: a.task_id, days: a.days }), budget: a.task_id && a.project_root ? budgetStatus(a.task_id, a.project_root) : undefined };
}
