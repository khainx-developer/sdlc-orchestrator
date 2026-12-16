import type { InstallContext } from "./types.js";

export function registerClaudeUserServers(c: InstallContext): void {
  const { o, d, servers, remote } = c;
  const run = d.shell;
  const claudeName = (key: string) => key.split("/").pop()!.replace(/[^A-Za-z0-9_-]/g, "-").replace(/-mcp-server$/, "");
  const commands = Object.entries(servers).map(([k, v]) => ({
    name: k,
    keep: false,
    remove: `claude mcp remove --scope user ${k}`,
    add: `claude mcp add --scope user ${k} -- ${v.command} "${v.args[0]}"`,
  }));
  const token = o.integrations ? c.githubToken() : undefined;
  if (o.integrations) {
    for (const [key, v] of Object.entries(remote)) {
      const name = claudeName(key);
      const auth = key === o.githubServerKey && token;
      const add = `claude mcp add --transport http --scope user ${name} ${v.url}`;
      commands.push({
        name,
        keep: !auth,
        remove: auth ? `claude mcp remove --scope user ${name}` : "",
        add: auth ? `${add} --header "Authorization: Bearer ${token}"` : add,
      });
    }
  }
  const shown = (cmd: string) => (token ? cmd.split(token).join("***") : cmd);
  if (o.dryRun) {
    for (const x of commands) d.log(`[dry-run] would run ${shown(x.add)}`);
    return;
  }
  if (run("claude --version").status !== 0) {
    d.log(`! the claude command was not found, so the MCP servers were not registered. Install Claude Code, then run:\n  ${commands.map((x) => shown(x.add)).join("\n  ")}`);
    return;
  }
  for (const x of commands) {
    if (x.keep && run(`claude mcp get ${x.name}`).status === 0) {
      d.log(`kept existing MCP server ${x.name} in Claude Code`);
      continue;
    }
    if (x.remove) run(x.remove);
    const added = run(x.add);
    if (added.status === 0) d.log(`registered MCP server ${x.name} in Claude Code (user scope)`);
    else d.log(`! could not register ${x.name}: ${shown((added.stderr || added.stdout || "").trim())}\n  run: ${shown(x.add)}`);
  }
  if (o.integrations) d.log(token ? "GitHub is registered with your token. Jira needs a one-time sign-in: open Claude Code and run /mcp." : "No GitHub token found (run `gh auth login` or pass --github-token-env <VAR>), so the GitHub server has no login. Jira needs a one-time sign-in: open Claude Code and run /mcp.");
}
