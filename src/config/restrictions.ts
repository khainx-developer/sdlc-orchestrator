import { loadConfig, projectConfig } from "./config.js";

export interface RestrictionsConfig {
  enabled?: boolean;
  deny_read?: string[];
  deny_commands?: string[];
  sandbox?: boolean;
}

export interface Restrictions {
  enabled: boolean;
  deny_read: string[];
  deny_commands: string[];
  sandbox: boolean;
}

export const DEFAULT_DENY_READ = [
  ".env", ".env.local", ".env.*.local", ".env.production", ".env.development", ".env.staging",
  "*.pem", "*.key", "*.pfx", "*.p12", "id_rsa", "id_ed25519",
  "**/secrets/**", "**/.ssh/**", "**/.aws/**",
];
export const DEFAULT_DENY_COMMANDS = ["sudo", "ssh", "scp"];

const uniq = (a: string[]) => [...new Set(a.map((x) => x.trim()).filter(Boolean))];

export function restrictionsFor(root: string): Restrictions {
  const g = loadConfig().restrictions ?? {};
  const p = projectConfig(root)?.restrictions ?? {};
  const enabled = p.enabled ?? g.enabled ?? true;
  if (!enabled) return { enabled: false, deny_read: [], deny_commands: [], sandbox: false };
  return {
    enabled: true,
    deny_read: uniq([...DEFAULT_DENY_READ, ...(g.deny_read ?? []), ...(p.deny_read ?? [])]),
    deny_commands: uniq([...DEFAULT_DENY_COMMANDS, ...(g.deny_commands ?? []), ...(p.deny_commands ?? [])]),
    sandbox: p.sandbox ?? g.sandbox ?? false,
  };
}

export interface RestrictionsReport {
  applied: string[];
  not_enforced: string[];
}
