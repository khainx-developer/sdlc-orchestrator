export interface Workspace {
  root: string;
  readRoots: string[];
  writable: boolean;
}

export interface ResourceLimits {
  memoryMb?: number;
  cpus?: number;
}

export interface ProcessSpec {
  command: string;
  args: string[];
  cwd: string;
  shell: boolean;
  env?: NodeJS.ProcessEnv;
  stdin?: string;
  workspace?: Workspace;
  limits?: ResourceLimits;
}

export interface ProcessHandlers {
  onStdout(chunk: Buffer | string): void;
  onStderr(chunk: Buffer | string): void;
  onExit(code: number | null, error?: Error): void;
}

export interface RuntimeProcess {
  pid?: number;
  enforcement?: string[];
}

export type ProcessState = "alive" | "dead" | "reused";

export interface Runtime {
  readonly isolated?: boolean;
  start(spec: ProcessSpec, handlers: ProcessHandlers): RuntimeProcess;
  kill(pid?: number): void;
  check(pid: number, startedAt?: string): ProcessState;
  startedAt(pid: number): Promise<string | null>;
}
