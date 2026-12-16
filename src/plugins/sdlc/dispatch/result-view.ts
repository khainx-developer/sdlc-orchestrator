import { factoryClient } from "./factory-client.js";
import { fromExecutionRecord } from "../stores/dispatch-record.js";

export async function dispatchResultView(dispatch_id: string, include_raw?: boolean, wait_seconds?: number) {
  const { output, ...rest } = fromExecutionRecord(await factoryClient.get(dispatch_id, wait_seconds));
  const next = rest.status === "waiting_for_developer" ? `tell the developer to run: sdlc-orchestrator verify done ${dispatch_id}` : rest.status === "paused" ? `the developer paused it; they resume it with: sdlc-orchestrator verify resume ${dispatch_id}` : undefined;
  const view = next ? { ...rest, next } : rest;
  return include_raw || !rest.artifact ? { ...view, output } : view;
}
