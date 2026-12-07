import { createServer, type IncomingMessage, type ServerResponse, type Server } from "node:http";
import { createHash, timingSafeEqual } from "node:crypto";
import type { Workflow } from "../workflow/service.js";
import { WorkflowError, ConflictError } from "../workflow/errors.js";
import { PAGE } from "./page.js";
import { processStats } from "../workflow/metrics.js";

/**
 * The local dashboard's HTTP side: JSON over a `Workflow` opened read-only, plus the one static page. It holds no rules; every
 * answer comes from a Workflow method, the same ones the MCP tools use.
 *
 * Without `actions` only GET is accepted. With `actions`, two human actions are accepted as POST: approving a waiting gate and
 * answering open questions. They go through a separate writable `Workflow` (`open`), and only with the per-start `token`, a
 * same-origin `Origin` header and a JSON content type, so another web page in the browser cannot post to the local port.
 */
export interface UiActions {
  /** per-start secret; the page gets it in the URL fragment, which the browser never sends to a server */
  token: string;
  /** a writable Workflow, opened when first needed */
  open: () => Workflow;
  /** recorded as `ui:<user>` in approved_by */
  user: string;
}

export function createUiServer(wf: Workflow, actions?: UiActions): Server {
  return createServer((req, res) => {
    const post = req.method === "POST";
    // a refused rule on a read is "not found" (unknown task); on a write it is a bad request, and a moved-on state is a conflict
    const fail = (e: any) => send(res, e instanceof ConflictError ? 409 : post && e instanceof Error ? 400 : e instanceof WorkflowError ? 404 : 500, { error: e?.message ?? String(e) });
    try {
      if (req.method === "POST") void handlePost(wf, actions, req, res).catch(fail);
      else handle(wf, actions, req, res);
    } catch (e: any) { fail(e); }
  });
}

const MAX_BODY = 64 * 1024;
const digest = (s: string) => createHash("sha256").update(s).digest();

function readJson(req: IncomingMessage): Promise<any> {
  return new Promise((ok, fail) => {
    let size = 0; const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => { size += c.length; if (size > MAX_BODY) { fail(Object.assign(new Error("request body too large"), { status: 413 })); req.destroy(); } else chunks.push(c); });
    req.on("end", () => { try { ok(JSON.parse(Buffer.concat(chunks).toString("utf8") || "null")); } catch { fail(new WorkflowError("the body is not valid JSON")); } });
    req.on("error", fail);
  });
}

async function handlePost(_wf: Workflow, actions: UiActions | undefined, req: IncomingMessage, res: ServerResponse) {
  if (!hostOk(req)) return send(res, 403, { error: "unexpected Host header" });
  if (!actions) return send(res, 405, { error: "read-only: only GET is accepted" });
  if (req.headers.origin !== `http://${req.headers.host}`) return send(res, 403, { error: "cross-origin request refused" });
  if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? "")) return send(res, 415, { error: "send application/json" });
  const given = req.headers["x-ui-token"];
  if (typeof given !== "string" || !timingSafeEqual(digest(given), digest(actions.token))) return send(res, 403, { error: "missing or wrong token: open the dashboard with the URL printed by `sdlc-orchestrator ui`" });
  let body: any;
  try { body = await readJson(req); } catch (e: any) { return send(res, e.status ?? 400, { error: e.message }); }
  const path = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
  const m = /^\/api\/tasks\/([^/]+)\/(approve|answers)$/.exec(path);
  if (!m) return send(res, 404, { error: "not found" });
  const id = decodeURIComponent(m[1]);
  if (!body || typeof body !== "object" || typeof body.stage !== "string" || !Number.isInteger(body.version)) return send(res, 400, { error: "stage (text) and version (whole number, the one you read) are required" });
  const w = actions.open();
  if (m[2] === "approve") return send(res, 200, w.approveWaiting(id, body.stage, `ui:${actions.user}`, body.version));
  const answers = Array.isArray(body.answers) ? body.answers : [];
  const accept = Array.isArray(body.accept_suggested) ? body.accept_suggested : [];
  if (![...answers.flatMap((a: any) => [a?.id, a?.answer]), ...accept].every((x) => typeof x === "string")) return send(res, 400, { error: "answers must be {id, answer} text pairs and accept_suggested a list of ids" });
  const r = w.answerQuestions(id, body.stage, answers, accept, "ui-answers", body.version);
  return send(res, 200, { ok: true, version: r.version, decided: r.decided, remaining_count: r.remaining_count, remaining: r.remaining });
}

function send(res: ServerResponse, status: number, body: unknown, type = "application/json; charset=utf-8") {
  res.writeHead(status, { "content-type": type, "cache-control": "no-store", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'" });
  res.end(typeof body === "string" ? body : JSON.stringify(body));
}

/** Only the loopback names the server is bound to; blocks a web page that rebinds its own DNS name to 127.0.0.1. */
function hostOk(req: IncomingMessage): boolean {
  const h = (req.headers.host ?? "").replace(/:\d+$/, "").toLowerCase();
  return h === "127.0.0.1" || h === "localhost" || h === "[::1]";
}

function handle(wf: Workflow, actions: UiActions | undefined, req: IncomingMessage, res: ServerResponse) {
  if (!hostOk(req)) return send(res, 403, { error: "unexpected Host header" });
  if (req.method !== "GET") return send(res, 405, { error: actions ? "only GET and POST are accepted" : "read-only: only GET is accepted" });
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  const q = url.searchParams;
  const path = url.pathname;
  if (path === "/") return send(res, 200, PAGE, "text/html; charset=utf-8");
  if (path === "/api/session") return send(res, 200, { actions: !!actions });
  if (path === "/api/repos") return send(res, 200, wf.taskRepos());
  if (path === "/api/inbox") return send(res, 200, wf.inbox(q.get("repo") ?? undefined));
  if (path === "/api/usage") {
    const d = q.get("days");
    if (d !== null && !/^\d{1,4}$/.test(d)) return send(res, 400, { error: "days must be a whole number" });
    return send(res, 200, wf.costView(d === null || d === "0" ? undefined : Number(d)));
  }
  if (path === "/api/stats") {
    const d = q.get("days");
    if (d !== null && !/^\d{1,4}$/.test(d)) return send(res, 400, { error: "days must be a whole number" });
    return send(res, 200, processStats(wf, { projectRoot: q.get("repo") ?? undefined, days: d === null || d === "0" ? undefined : Number(d) }));
  }
  if (path === "/api/autopilot/runs") return send(res, 200, wf.runs(Number(q.get("limit")) > 0 ? Math.min(Number(q.get("limit")), 50) : 10));
  const run = /^\/api\/autopilot\/runs\/([^/]+)$/.exec(path);
  if (run) {
    const id = decodeURIComponent(run[1]);
    const latest = id === "latest" ? wf.runs(1)[0] : undefined;
    if (id === "latest" && !latest) return send(res, 200, null);
    return send(res, 200, wf.autonomy.runView(latest?.run_id ?? id));
  }
  if (path === "/api/tasks") return send(res, 200, wf.listTasks({ project_root: q.get("repo") ?? undefined, stage: q.get("stage") ?? undefined, all: q.get("all") === "1" }));
  const one = /^\/api\/tasks\/([^/]+)$/.exec(path);
  if (one) return send(res, 200, wf.taskView(decodeURIComponent(one[1])));
  // the file is found through the database (task, stage, version), never from a path in the request
  const doc = /^\/api\/tasks\/([^/]+)\/documents\/([^/]+)$/.exec(path);
  if (doc) {
    const [id, stage] = [decodeURIComponent(doc[1]), decodeURIComponent(doc[2])];
    const v = q.get("version");
    if (v !== null && !/^\d+$/.test(v)) return send(res, 400, { error: "version must be a number" });
    const a = wf.getArtifact(id, stage, v === null ? undefined : Number(v));
    return send(res, 200, { stage, version: a.version, content: a.content, path: a.path, skill_version: a.skill_version, platform: a.platform, created_at: a.created_at, versions: wf.artifactVersions(id, stage) });
  }
  return send(res, 404, { error: "not found" });
}
