import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, posix, relative, resolve, sep } from "node:path";
import { checkProcess, findCommand, killTree, processStartTimeAsync } from "./process.js";
import type { ProcessHandlers, ProcessSpec, Runtime, RuntimeProcess } from "./runtime.js";

export interface ContainerConfig {
  engine?: string;
  image?: string;
  network?: string;
  memory_mb?: number;
  cpus?: number;
  env?: string[];
}

export interface ContainerOptions {
  engine: string;
  image: string;
  network?: string;
  memoryMb?: number;
  cpus?: number;
  env: string[];
  engineArgs?: string[];
  hostPlatform?: NodeJS.Platform;
}

export class ContainerRefusal extends Error {}

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function containerOptions(cfg: ContainerConfig | undefined): ContainerOptions {
  if (!cfg?.image) throw new ContainerRefusal("the container runtime needs an image: set container.image (for example: sdlc-orchestrator config set container.image my-worker-image)");
  const env = cfg.env ?? [];
  const bad = env.find((n) => !ENV_NAME.test(n));
  if (bad) throw new ContainerRefusal(`container.env: '${bad}' is not a variable name`);
  return { engine: cfg.engine || "docker", image: cfg.image, network: cfg.network, memoryMb: cfg.memory_mb, cpus: cfg.cpus, env };
}

interface Mount { src: string; dst: string; readOnly: boolean }

const inside = (parent: string, child: string) => {
  const r = relative(parent, child);
  return r === "" || (!r.startsWith("..") && !isAbsolute(r));
};

function mountFolder(label: string, path: string, o: ContainerOptions): { src: string; dst: string; given: string } {
  if (!isAbsolute(path)) throw new ContainerRefusal(`${label} '${path}' must be an absolute path`);
  if (/[,\r\n]/.test(path)) throw new ContainerRefusal(`${label} '${path}' has a comma or line break in its path, which a mount cannot carry`);
  let src: string;
  try {
    src = realpathSync(path);
    if (!statSync(src).isDirectory()) throw new Error("not a folder");
  } catch {
    throw new ContainerRefusal(`${label} '${path}' does not exist or is not a folder`);
  }
  if (inside(src, realpathSync(homedir()))) throw new ContainerRefusal(`${label} '${path}' is a filesystem root or holds the home folder; only a project folder may be mounted`);
  const given = resolve(path);
  return { src, given, dst: containerPathOf(given, o.hostPlatform ?? process.platform) };
}

const isWindowsHost = (o: ContainerOptions) => (o.hostPlatform ?? process.platform) === "win32";

export function containerPathOf(host: string, hostPlatform: NodeJS.Platform): string {
  if (hostPlatform !== "win32") return host;
  const m = /^([A-Za-z]):[\\/]*(.*)$/.exec(host);
  if (!m) throw new ContainerRefusal(`'${host}' is not a drive path`);
  return `/mnt/${m[1].toLowerCase()}${m[2] ? "/" + m[2].replace(/[\\/]+/g, "/") : ""}`;
}

export interface PathMapping { host: string; container: string }

const escapeRegex = (c: string) => c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function hostPathPattern(host: string): RegExp {
  const body = host.replace(/[\\/]+$/, "").split(/[\\/]+/).map((seg) => [...seg].map(escapeRegex).join("")).join("(?:\\\\{1,4}|/)+");
  return new RegExp(`${body}(?=[\\\\/]|$|[\\s"'\`)\\],;:<>|])((?:(?:\\\\{1,4}|/)[^\\s"'\`<>|*?,;]*)?)`, "gi");
}

export function rewriteHostPaths(text: string, maps: PathMapping[], hostPlatform: NodeJS.Platform): string {
  if (hostPlatform !== "win32") return text;
  let out = text;
  for (const m of [...maps].sort((a, b) => b.host.length - a.host.length)) {
    out = out.replace(hostPathPattern(m.host), (_all, tail: string) => m.container + tail.replace(/(?:\\{1,4}|\/)+/g, "/"));
  }
  return out;
}

export interface ContainerPlan {
  args: string[];
  stdin?: string;
  env: NodeJS.ProcessEnv;
  enforcement: string[];
}

export function planContainerRun(spec: ProcessSpec, o: ContainerOptions, name: string, hostEnv: NodeJS.ProcessEnv = process.env): ContainerPlan {
  const ws = spec.workspace;
  if (!ws) throw new ContainerRefusal("a container run needs a workspace: the folders to mount");
  const root = mountFolder("workspace", ws.root, o);
  const reads = ws.readRoots.map((p) => mountFolder("read folder", p, o));
  const folders = [{ ...root, readOnly: !ws.writable }, ...reads.filter((r) => !inside(root.src, r.src)).map((r) => ({ ...r, readOnly: true }))];

  let realCwd: string;
  try { realCwd = realpathSync(spec.cwd); } catch { throw new ContainerRefusal(`working folder '${spec.cwd}' does not exist`); }
  const home = folders.find((m) => inside(m.src, realCwd)) ?? reads.map((r) => ({ ...r, readOnly: true })).find((m) => inside(m.src, realCwd));
  if (!home) throw new ContainerRefusal(`working folder '${spec.cwd}' is outside the workspace`);
  const workdir = posix.join(home.dst, relative(home.src, realCwd).split(sep).join("/"));

  const mounts: Mount[] = [];
  for (const m of folders.sort((a, b) => a.dst.length - b.dst.length)) if (!mounts.some((x) => x.dst === m.dst)) mounts.push(m);

  const args = ["run", "--rm", "-i", "--init", "--name", name, "-w", workdir];
  if (typeof process.getuid === "function" && typeof process.getgid === "function") args.push("--user", `${process.getuid()}:${process.getgid()}`);
  for (const m of mounts) args.push("--mount", `type=bind,src=${m.src},dst=${m.dst}${m.readOnly ? ",readonly" : ""}`);
  if (o.network) args.push("--network", o.network);
  const memoryMb = spec.limits?.memoryMb ?? o.memoryMb;
  const cpus = spec.limits?.cpus ?? o.cpus;
  if (memoryMb) args.push("--memory", `${memoryMb}m`);
  if (cpus) args.push("--cpus", String(cpus));

  const source = spec.env ?? hostEnv;
  const env: NodeJS.ProcessEnv = { ...hostEnv };
  const passed = o.env.filter((n) => source[n] !== undefined);
  for (const n of passed) { env[n] = source[n]; args.push("-e", n); }
  const maps = [...folders, ...reads].flatMap((m) => [{ host: m.given, container: m.dst }, { host: m.src, container: m.dst }]);
  const platform = o.hostPlatform ?? process.platform;
  if (typeof process.getuid === "function") args.push("-e", "HOME=/tmp/worker-home");
  args.push(o.image, spec.command, ...spec.args.map((a) => rewriteHostPaths(a, maps, platform)));

  const enforcement = [
    `container image ${o.image}`,
    `workspace mounted ${ws.writable ? "read-write" : "read-only"}`,
    ...(reads.length ? [`${reads.length} read folder(s) mounted read-only`] : []),
    ...(o.network ? [`network ${o.network}`] : []),
    `${passed.length} environment variable(s) passed by name`,
  ];
  return { args, env, enforcement, stdin: spec.stdin === undefined ? undefined : rewriteHostPaths(spec.stdin, maps, platform) };
}

export class ContainerRuntime implements Runtime {
  readonly isolated = true;
  private live = new Map<number, { name: string; exe: string }>();
  constructor(private o: ContainerOptions) {}

  start(spec: ProcessSpec, h: ProcessHandlers): RuntimeProcess {
    const refuse = (e: Error): RuntimeProcess => { setImmediate(() => h.onExit(null, e)); return {}; };
    const name = `ai-worker-${randomBytes(6).toString("hex")}`;
    let plan: ContainerPlan;
    let exe: string;
    try {
      const found = findCommand(this.o.engine);
      if (!found) throw new ContainerRefusal(`container engine '${this.o.engine}' not found; install it, or use the local runtime`);
      exe = found;
      plan = planContainerRun(spec, this.o, name);
    } catch (e: any) { return refuse(e); }
    const child = spawn(exe, [...(this.o.engineArgs ?? []), ...plan.args], { env: plan.env, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    if (child.pid) this.live.set(child.pid, { name, exe });
    child.stdout.on("data", h.onStdout);
    child.stderr.on("data", h.onStderr);
    child.stdin.on("error", () => undefined);
    if (plan.stdin !== undefined) child.stdin.end(plan.stdin); else child.stdin.end();
    child.on("error", (e) => h.onExit(null, e));
    child.on("close", (code) => { if (child.pid) this.live.delete(child.pid); h.onExit(code); });
    return { pid: child.pid, enforcement: plan.enforcement };
  }

  kill(pid?: number): void {
    if (!pid) return;
    const c = this.live.get(pid);
    if (c) { try { execFileSync(c.exe, [...(this.o.engineArgs ?? []), "kill", c.name], { stdio: "ignore", windowsHide: true, timeout: 15_000 }); } catch { /* already gone */ } }
    if (this.live.has(pid)) killTree(pid);
  }
  check(pid: number, startedAt?: string) { return checkProcess(pid, startedAt); }
  startedAt(pid: number) { return processStartTimeAsync(pid); }
}
