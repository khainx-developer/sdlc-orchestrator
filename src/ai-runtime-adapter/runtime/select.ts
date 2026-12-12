import { ContainerRuntime, containerOptions, type ContainerConfig } from "./container.js";
import { localRuntime } from "./local.js";
import type { Runtime } from "./runtime.js";

export type RuntimeKind = "local" | "container";

export function selectRuntime(kind: RuntimeKind | undefined, container: ContainerConfig | undefined): Runtime {
  if (kind !== "container") return localRuntime;
  return new ContainerRuntime(containerOptions(container));
}
