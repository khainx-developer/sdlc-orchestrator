import type { DispatchMeta } from "../stores/dispatch-store.js";
import type { Runtime } from "../../../ai-runtime-adapter/runtime/runtime.js";

export const running = new Map<string, { meta: DispatchMeta; pid?: number; runtime: Runtime }>();
export const waiting = new Map<string, (reason: string) => void>();
