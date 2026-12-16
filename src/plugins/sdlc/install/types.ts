import type { ModelTier } from "../../../config/config.js";

export type InstallTarget = "copilot-cli" | "claude" | "cursor";

export interface InstallOptions {
  packageRoot: string;
  targets: InstallTarget[];
  scope: "user" | "repo";
  repos: string[];
  dryRun: boolean;
  integrations: boolean;
  jiraServerKey: string;
  githubServerKey: string;
  githubTokenEnv?: string;
  platform?: string;
  testCommand?: string;
  tiers: { tier: ModelTier; spec: string }[];
}

export interface ShellResult { status: number | null; stdout: string; stderr: string }

export interface InstallDeps {
  shell: (command: string) => ShellResult;
  log: (line: string) => void;
}

export class InstallError extends Error {}

export interface LocalServer { command: string; args: string[] }

export interface InstallContext {
  o: InstallOptions;
  d: InstallDeps;
  servers: Record<string, LocalServer>;
  remote: Record<string, { url: string }>;
  write(file: string, content: string): void;
  githubToken(): string | undefined;
}
