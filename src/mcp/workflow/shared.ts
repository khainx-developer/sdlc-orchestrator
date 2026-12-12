import { z } from "zod";
import { Workflow, WorkflowError } from "../../plugins/sdlc/workflow/service.js";
import { createEngine } from "../../plugins/sdlc/engine/wire.js";

export const wf = new Workflow();
export const engine = createEngine(wf);

export type Result = { content: { type: "text"; text: string }[]; isError?: boolean };
export async function run(fn: () => unknown | Promise<unknown>): Promise<Result> {
  try {
    const out = await fn();
    return { content: [{ type: "text", text: JSON.stringify(out, null, 2) }] };
  } catch (e: any) {
    const known = e instanceof WorkflowError || e?.name === "ZodError";
    return { content: [{ type: "text", text: `${known ? "" : "internal error: "}${e?.message ?? e}` }], isError: true };
  }
}

export const Flags = z.object({
  files_affected: z.number().int().min(0),
  reversible: z.boolean(),
  breaking: z.boolean(),
  has_precedent: z.boolean(),
  requirement_clarity: z.enum(["high", "low"]),
});
export const tid = z.string().describe("task_id");
