import { readFileSync, existsSync, copyFileSync } from "node:fs";
import { parseJsonc } from "../../../shared/jsonc.js";
import type { InstallContext } from "./types.js";

export function mergeMcp(c: InstallContext, file: string, withType: boolean, cli = false, bearer?: string): void {
  const { o, d, servers, remote } = c;
  const entries: Record<string, any> = Object.fromEntries(
    Object.entries(servers).map(([k, v]) => [k, cli ? { type: "local", ...v, tools: ["*"] } : withType ? { type: "stdio", ...v } : v])
  );
  const extra = o.integrations
    ? Object.fromEntries(Object.entries(remote).map(([k, v]) => [k, cli ? { type: "http", ...v, tools: ["*"] } : withType ? { type: "http", ...v } : v]))
    : {};
  let cfg: any = {};
  if (existsSync(file)) {
    const parsed = parseJsonc(readFileSync(file, "utf8"));
    if (!parsed) {
      d.log(`! ${file} is not valid JSON; left untouched. Add this under "mcpServers":\n${JSON.stringify(entries, null, 2)}`);
      return;
    }
    cfg = parsed.data;
    if (!o.dryRun) copyFileSync(file, `${file}.bak`);
    if (parsed.hadComments) d.log(`! ${file} contained comments; they are not preserved (original saved as ${file}.bak)`);
  }
  const existing = cfg.mcpServers ?? {};
  const add = Object.fromEntries(Object.entries(extra).filter(([k]) => !(k in existing)));
  cfg.mcpServers = { ...existing, ...add, ...entries };
  if (bearer && o.integrations) {
    const current = cfg.mcpServers[o.githubServerKey] ?? (withType ? { type: "http", ...remote[o.githubServerKey] } : remote[o.githubServerKey]);
    cfg.mcpServers[o.githubServerKey] = { ...current, headers: { Authorization: `Bearer ${bearer}`, ...(current.headers ?? {}) } };
  }
  c.write(file, JSON.stringify(cfg, null, 2));
}
