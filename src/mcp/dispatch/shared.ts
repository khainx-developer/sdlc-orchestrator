import { z } from "zod";

export type Result = { content: { type: "text"; text: string }[]; isError?: boolean };
export async function run(fn: () => unknown | Promise<unknown>): Promise<Result> {
  try { return { content: [{ type: "text", text: JSON.stringify(await fn(), null, 2) }] }; }
  catch (e: any) { return { content: [{ type: "text", text: e?.message ?? String(e) }], isError: true }; }
}

export const overrideBudgetArg = z.boolean().optional().describe("only after the human agreed: go ahead although the task is over its budget (see budget in config.json)");
export const baseArg = z.string().nullish().describe("use `base_branch` from get_task_state: a new task branch starts from it. Ignored when the branch already exists");
export const platformArg = z.string().nullish().describe("AI platform for this dispatch (claude | copilot | cursor | any id declared in config.json). Omit or pass null to use configured routing.");
