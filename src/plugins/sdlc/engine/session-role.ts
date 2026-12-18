import type { Action } from "./next-action.js";

export function sessionRole(action: Action): string {
  if (action.kind === "start_review") return "review";
  if (action.kind !== "dispatch") return "";
  if (action.mode === "coding") return "coding";
  if (action.mode === "authoring") return "test-authoring";
  return action.stage;
}
