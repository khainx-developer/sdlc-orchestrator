export interface ProcessSpec {
  command: string;
  args: string[];
  cwd: string;
  shell: boolean;
  env?: NodeJS.ProcessEnv;
  stdin?: string;
}

export interface ProcessHandlers {
  onStdout(chunk: Buffer | string): void;
  onStderr(chunk: Buffer | string): void;
  onExit(code: number | null, error?: Error): void;
}

export interface RuntimeProcess {
  pid?: number;
}

export type ProcessState = "alive" | "dead" | "reused";

export interface Runtime {
  start(spec: ProcessSpec, handlers: ProcessHandlers): RuntimeProcess;
  kill(pid?: number): void;
  check(pid: number, startedAt?: string): ProcessState;
  startedAt(pid: number): Promise<string | null>;
}
