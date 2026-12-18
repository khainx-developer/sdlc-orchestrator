import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { request } from "node:http";
import type { AddressInfo } from "node:net";

const data = mkdtempSync(join(tmpdir(), "sdlc-ui-"));
process.env.SDLC_DATA_DIR = data;
const { Workflow } = await import("../plugins/sdlc/workflow/service.js");
(await import("./auto-assess.js")).autoAssessAll(Workflow);
const { updatePolicy } = await import("../plugins/sdlc/workflow/policy.js");
const { createUiServer } = await import("../ui/server.js");

const risky = { files_affected: 1, reversible: true, breaking: true, has_precedent: true, requirement_clarity: "high" as const };
const REQ = "# Requirement: x\n\n## Acceptance Criteria\n1. a failing send is retried 3 times\n2. a permanent failure returns false\n\n## Open Questions\nNone.\n"; // passes the requirement quality gate

updatePolicy({ requires_human_approval: [{ stage: "plan", when: "risky", auto_approve_after_hours: 0.0000001 }, { stage: "verification", when: "always", auto_approve_after_hours: null }] });
const wf = new Workflow();
const waiting = wf.createTask({ project_root: "/r", title: "needs a nod", source: "adhoc", flags: risky });
for (const s of ["requirement", "design"]) wf.recordArtifact(waiting.task_id, s, s === "requirement" ? REQ : s);
wf.recordArtifact(waiting.task_id, "plan", "# Plan\n\n## Open Questions\n\n1. Which queue?\n   - Suggested: the default one\n");
wf.transition(waiting.task_id, "plan", "x");
const other = wf.createTask({ project_root: "/other", title: "elsewhere", source: "adhoc", flags: risky });

function get(port: number, path: string, opts: { method?: string; host?: string } = {}): Promise<{ status: number; body: string }> {
  return new Promise((ok, fail) => {
    const r = request({ host: "127.0.0.1", port, path, method: opts.method ?? "GET", headers: opts.host ? { host: opts.host } : {} }, (res) => {
      let body = ""; res.on("data", (d) => (body += d)); res.on("end", () => ok({ status: res.statusCode!, body }));
    });
    r.on("error", fail); r.end();
  });
}
async function withServer(fn: (port: number) => Promise<void>) {
  const server = createUiServer(new Workflow(join(data, "workflow.db"), { readOnly: true }));
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  try { await fn((server.address() as AddressInfo).port); } finally { server.close(); }
}

test("pendingGates lists a waiting approval and never approves it, unlike checkGates", () => {
  const before = wf.pendingGates().filter((g) => g.task_id === waiting.task_id);
  assert.equal(before.length, 1);
  assert.equal(wf.pendingGates().filter((g) => g.task_id === waiting.task_id).length, 1, "reading twice changes nothing");
  assert.ok(wf.db.prepare("SELECT 1 FROM approvals WHERE task_id=?").get(waiting.task_id) === undefined);
});

test("inbox collects approvals and open questions, and filters by repo", () => {
  const all = wf.inbox();
  assert.ok(all.approvals.some((a) => a.task_id === waiting.task_id));
  const q: any = all.questions.find((x: any) => x.task_id === waiting.task_id);
  assert.equal(q.count, 1);
  assert.equal(q.questions[0].suggested, "the default one");
  const mine = wf.inbox("/r");
  assert.ok(mine.approvals.every((a) => a.project_root === "/r"));
  assert.ok(!wf.inbox("/other").approvals.some((a) => a.task_id === waiting.task_id));
  assert.deepEqual(wf.listTasks({ project_root: "/other" }).map((t) => t.task_id), [other.task_id]);
  assert.deepEqual(wf.taskRepos().sort(), ["/other", "/r"]);
});

test("dashboard serves the page and JSON from a read-only connection", async () => {
  await withServer(async (port) => {
    const page = await get(port, "/");
    assert.equal(page.status, 200);
    assert.match(page.body, /SDLC Orchestrator/);
    const stats = JSON.parse((await get(port, "/api/stats?days=30")).body);
    assert.ok(stats.tasks?.total >= 1 && Array.isArray(stats.stage_hours), JSON.stringify(stats).slice(0, 300));
    assert.equal((await get(port, "/api/stats?days=x")).status, 400);
    const inbox = JSON.parse((await get(port, "/api/inbox")).body);
    assert.ok(inbox.approvals.some((a: any) => a.task_id === waiting.task_id));
    assert.equal(JSON.parse((await get(port, "/api/tasks?repo=%2Fother")).body).length, 1);
    assert.deepEqual(JSON.parse((await get(port, "/api/repos")).body).sort(), ["/other", "/r"]);
    const one = JSON.parse((await get(port, `/api/tasks/${waiting.task_id}`)).body);
    assert.equal(one.task.title, "needs a nod");
    assert.ok(Array.isArray(one.transitions) && Array.isArray(one.reviews));
  });
});

test("dashboard refuses writes, odd hosts, unknown routes and unknown tasks; the connection cannot write", async () => {
  await withServer(async (port) => {
    assert.equal((await get(port, "/api/inbox", { method: "POST" })).status, 405);
    assert.equal((await get(port, `/api/tasks/${waiting.task_id}`, { method: "DELETE" })).status, 405);
    assert.equal((await get(port, "/api/inbox", { host: "evil.example" })).status, 403);
    assert.equal((await get(port, "/etc/passwd")).status, 404);
    assert.equal((await get(port, "/api/tasks/nope")).status, 404);
  });
  const ro = new Workflow(join(data, "workflow.db"), { readOnly: true });
  assert.throws(() => ro.approve(waiting.task_id, "plan", "ui"), /readonly|read-only|read only/i);
  assert.ok(existsSync(join(data, "workflow.db")));
});

test("task view carries stages, gate, documents with versions; the document endpoint finds files through the database", async () => {
  wf.recordArtifact(waiting.task_id, "plan", "# Plan\n\n## Open Questions\n\nNo open questions.\n"); // version 2
  const v = wf.taskView(waiting.task_id);
  assert.ok(v.stages.includes("plan") && v.stages.includes("requirement"));
  assert.equal(v.gate?.stage, "plan");
  assert.deepEqual(v.documents.find((d) => d.stage === "plan")!.versions.map((x) => x.version), [1, 2]);
  await withServer(async (port) => {
    const view = JSON.parse((await get(port, `/api/tasks/${waiting.task_id}`)).body);
    assert.equal(view.gate.task_id, waiting.task_id);
    const latest = JSON.parse((await get(port, `/api/tasks/${waiting.task_id}/documents/plan`)).body);
    assert.equal(latest.version, 2);
    assert.match(latest.content, /No open questions/);
    assert.equal(latest.versions.length, 2);
    const first = JSON.parse((await get(port, `/api/tasks/${waiting.task_id}/documents/plan?version=1`)).body);
    assert.match(first.content, /Which queue/);
    assert.equal((await get(port, `/api/tasks/${waiting.task_id}/documents/plan?version=abc`)).status, 400);
    assert.equal((await get(port, `/api/tasks/${waiting.task_id}/documents/..%2F..%2Fsecret`)).status, 404);
    assert.equal((await get(port, `/api/tasks/${waiting.task_id}/documents/design?version=9`)).status, 404);
    assert.equal((await get(port, `/api/tasks/nope/documents/plan`)).status, 404);
  });
});

test("the page script is valid JavaScript and holds no raw HTML insertion", async () => {
  const { PAGE } = await import("../ui/page.js");
  const js = PAGE.split("<script>")[1].split("</script>")[0];
  assert.doesNotThrow(() => new Function(js));
  assert.doesNotMatch(js, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
});

test("cost view adds up finished sessions per task, marks estimates, and the task view carries the task's cost", async () => {
  const { dispatchDir, metaFile } = await import("../plugins/sdlc/stores/dispatch-store.js");
  const { mkdirSync, writeFileSync } = await import("node:fs");
  const put = (id: string, usage: object, extra: object = {}) => {
    mkdirSync(dispatchDir(id), { recursive: true });
    writeFileSync(metaFile(id), JSON.stringify({ dispatch_id: id, kind: "analysis", task_id: waiting.task_id, platform: "claude", project_root: "/r", status: "completed", started_at: new Date().toISOString(), finished_at: new Date().toISOString(), duration_ms: 2000, usage, ...extra }));
  };
  put("d_aaaa0001", { source: "reported", input_tokens: 1000, output_tokens: 500, cost_usd: 0.12 });
  put("d_aaaa0002", { source: "estimated", input_tokens: 200, output_tokens: 100 });
  put("d_aaaa0003", { source: "reported", input_tokens: 5, output_tokens: 5 }, { status: "in-flight" }); // still running: not counted
  const c = wf.costView();
  const row = c.tasks.find((t) => t.task_id === waiting.task_id)!;
  assert.equal(row.title, "needs a nod");
  assert.equal(row.dispatches, 2);
  assert.equal(row.input_tokens, 1200);
  assert.equal(row.reported, 1, "one exact, one estimate");
  assert.equal(c.total.cost_usd, 0.12);
  assert.deepEqual(Object.keys(c.by_platform), ["claude"]);
  assert.equal(wf.costView(1).tasks.length, 1, "a recent window still includes them");
  await withServer(async (port) => {
    const api = JSON.parse((await get(port, "/api/usage?days=7")).body);
    assert.equal(api.tasks[0].task_id, waiting.task_id);
    assert.equal((await get(port, "/api/usage?days=abc")).status, 400);
    const view = JSON.parse((await get(port, `/api/tasks/${waiting.task_id}`)).body);
    assert.equal(view.cost.usage.dispatches, 2);
  });
});

test("autopilot endpoints: none yet is null, then the run with its tasks and decision log, never ticks", async () => {
  await withServer(async (port) => {
    assert.deepEqual(JSON.parse((await get(port, "/api/autopilot/runs")).body), []);
    assert.equal(JSON.parse((await get(port, "/api/autopilot/runs/latest")).body), null);
  });
  const { run } = wf.autonomy.startRun({ project_root: "/r", task_ids: [waiting.task_id], hours: 1 });
  wf.autonomy.log(run.run_id, waiting.task_id, "tick", "agent turn", {});
  wf.autonomy.log(run.run_id, waiting.task_id, "decision", "accepted the suggested answer to Q1", {});
  await withServer(async (port) => {
    const list = JSON.parse((await get(port, "/api/autopilot/runs")).body);
    assert.equal(list[0].run_id, run.run_id);
    for (const id of ["latest", run.run_id]) {
      const r = JSON.parse((await get(port, `/api/autopilot/runs/${id}`)).body);
      assert.equal(r.run.run_id, run.run_id);
      assert.equal(r.live, true);
      assert.equal(r.tasks[0].task_id, waiting.task_id);
      assert.ok(r.log.some((x: any) => x.kind === "decision"));
      assert.ok(!r.log.some((x: any) => x.kind === "tick"));
      assert.equal(r.budget.max > 0, true);
    }
    assert.equal((await get(port, "/api/autopilot/runs/run_nope")).status, 404);
  });
});


const TOKEN = "ab12".repeat(12); // hex, like the real one
async function withActions(fn: (port: number) => Promise<void>) {
  const server = createUiServer(new Workflow(join(data, "workflow.db"), { readOnly: true }), { token: TOKEN, user: "tester", open: () => wf });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  try { await fn((server.address() as AddressInfo).port); } finally { server.close(); }
}
function post(port: number, path: string, body: unknown, h: Record<string, string> = {}, raw?: string): Promise<{ status: number; json: any }> {
  const payload = raw ?? JSON.stringify(body);
  const headers: Record<string, string> = { "content-type": "application/json", origin: `http://127.0.0.1:${port}`, "x-ui-token": TOKEN, ...h };
  for (const k of Object.keys(headers)) if (headers[k] === "") delete headers[k];
  return new Promise((ok, fail) => {
    const r = request({ host: "127.0.0.1", port, path, method: "POST", headers }, (res) => {
      let b = ""; res.on("data", (d) => (b += d)); res.on("end", () => { let json: any = null; try { json = JSON.parse(b); } catch { /* not json */ } ok({ status: res.statusCode!, json }); });
    });
    r.on("error", (e: any) => (e.code === "ECONNRESET" ? ok({ status: 413, json: null }) : fail(e))); r.end(payload);
  });
}
const gated = (title: string) => {
  const t = wf.createTask({ project_root: "/r", title, source: "adhoc", flags: risky });
  for (const s of ["requirement", "design"]) wf.recordArtifact(t.task_id, s, s === "requirement" ? REQ : s);
  wf.recordArtifact(t.task_id, "plan", "# Plan v1");
  wf.transition(t.task_id, "plan", "x");
  return t.task_id;
};
const approvals = (id: string) => (wf.db.prepare("SELECT approved_by FROM approvals WHERE task_id=?").all(id) as { approved_by: string }[]).map((r) => r.approved_by);

test("actions need the token, a same-origin Origin and JSON; without actions every POST is refused", async () => {
  const id = gated("guarded");
  const url = `/api/tasks/${id}/approve`;
  await withServer(async (port) => assert.equal((await post(port, url, { stage: "plan", version: 1 })).status, 405));
  await withActions(async (port) => {
    const ok = { stage: "plan", version: 1 };
    assert.equal((await post(port, url, ok, { "x-ui-token": "" })).status, 403, "no token");
    assert.equal((await post(port, url, ok, { "x-ui-token": "wrong" })).status, 403, "wrong token");
    assert.equal((await post(port, url, ok, { origin: "http://evil.example" })).status, 403, "other origin");
    assert.equal((await post(port, url, ok, { origin: "" })).status, 403, "no origin");
    assert.equal((await post(port, url, ok, { "content-type": "text/plain" })).status, 415, "a form-style post");
    assert.equal((await post(port, url, null, {}, "{not json")).status, 400);
    assert.equal((await post(port, url, { stage: "plan" })).status, 400, "version is required");
    assert.equal((await post(port, url, { stage: "plan", version: "1" })).status, 400, "version must be a number");
    assert.equal((await post(port, url, null, {}, JSON.stringify({ stage: "plan", version: 1, pad: "x".repeat(70_000) }))).status, 413);
    assert.equal((await post(port, `/api/tasks/${id}/delete`, ok)).status, 404, "no other write routes");
    assert.deepEqual(approvals(id), [], "none of the refused requests approved anything");
    assert.equal(JSON.parse((await get(port, "/api/session")).body).actions, true);
    assert.ok(!(await get(port, "/")).body.includes(TOKEN), "the token is never in the page");
  });
  await withServer(async (port) => assert.equal(JSON.parse((await get(port, "/api/session")).body).actions, false));
});

test("approving: only what is waiting, only the version read; a revision afterwards voids it, as through MCP", async () => {
  const id = gated("approve me");
  const url = `/api/tasks/${id}/approve`;
  await withActions(async (port) => {
    assert.equal((await post(port, url, { stage: "plan", version: 99 })).status, 409, "not the version that exists");
    wf.recordArtifact(id, "plan", "# Plan v2");
    const stale = await post(port, url, { stage: "plan", version: 1 });
    assert.equal(stale.status, 409);
    assert.match(stale.json.error, /changed/);
    assert.deepEqual(approvals(id), [], "a stale approval is refused and nothing is recorded");
    assert.equal((await post(port, url, { stage: "design", version: 1 })).status, 409, "design is not waiting");
    assert.equal((await post(port, `/api/tasks/nope/approve`, { stage: "plan", version: 1 })).status, 409, "an unknown task has nothing waiting");

    const done = await post(port, url, { stage: "plan", version: 2 });
    assert.equal(done.status, 200);
    assert.deepEqual(approvals(id), ["ui:tester"]);
    assert.equal(wf.transition(id, "implementation", "go").stage, "implementation", "the gate is open, exactly as after approve_stage");

    assert.equal((await post(port, url, { stage: "plan", version: 2 })).status, 409, "nothing waits any more");
  });
  const again = gated("revised after approval");
  await withActions(async (port) => {
    assert.equal((await post(port, `/api/tasks/${again}/approve`, { stage: "plan", version: 1 })).status, 200);
    wf.recordArtifact(again, "plan", "# Plan, revised");
    assert.throws(() => wf.transition(again, "implementation", "go"), /requires human approval/, "a revision voids the approval");
    assert.ok(wf.pendingGates().some((g) => g.task_id === again), "and it waits for a human again");
  });
  const light = wf.createTask({ project_root: "/r", title: "no gate", source: "adhoc", flags: { ...risky, breaking: false } }).task_id;
  wf.recordArtifact(light, "plan", "# p");
  await withActions(async (port) => assert.equal((await post(port, `/api/tasks/${light}/approve`, { stage: "plan", version: 1 })).status, 409, "no gate on this task"));
});

test("answering: against the version read, recorded as a new version tagged ui-answers", async () => {
  const t = wf.createTask({ project_root: "/r", title: "ask me", source: "adhoc", flags: risky }).task_id;
  wf.recordArtifact(t, "requirement", "# Req\n\n## Open Questions\n\n1. Which queue?\n   - Suggested: the default one\n2. Retry how often?\n");
  const url = `/api/tasks/${t}/answers`;
  assert.deepEqual(wf.taskView(t).questions?.questions.map((q) => q.id), ["Q1", "Q2"]);
  await withActions(async (port) => {
    assert.equal((await post(port, url, { stage: "requirement", version: 7, answers: [{ id: "Q2", answer: "hourly" }] })).status, 409);
    assert.equal((await post(port, url, { stage: "requirement", version: 1, answers: [{ id: "Q9", answer: "x" }] })).status, 400, "unknown question");
    assert.equal((await post(port, url, { stage: "requirement", version: 1, answers: [{ id: "Q2", answer: 5 }] })).status, 400, "answers are text");
    assert.equal((await post(port, url, { stage: "requirement", version: 1 })).status, 400, "nothing to record");
    const r = await post(port, url, { stage: "requirement", version: 1, answers: [{ id: "Q2", answer: "hourly" }], accept_suggested: ["Q1"] });
    assert.equal(r.status, 200);
    assert.equal(r.json.version, 2);
    assert.equal(r.json.remaining_count, 0);
  });
  const doc = wf.getArtifact(t, "requirement");
  assert.equal(doc.version, 2);
  assert.equal(doc.platform, "ui-answers");
  assert.match(doc.content, /## Decisions[\s\S]*Which queue\? → the default one/);
  assert.match(doc.content, /## Decisions[\s\S]*Retry how often\? → hourly/);
  assert.equal(wf.taskView(t).questions?.questions.length, 0);
});


class FNode {
  children: any[] = []; attrs: Record<string, string> = {}; className = ""; value = ""; checked = false; selected = false; onclick: any; onchange: any; oninput: any;
  constructor(public tag = "#text", public data = "") {}
  append(...k: any[]) { for (const x of k) this.children.push(typeof x === "string" ? new FNode("#text", x) : x); }
  prepend(...k: any[]) { const old = this.children; this.children = []; this.append(...k); this.children.push(...old); }
  replaceChildren(...k: any[]) { this.children = []; this.append(...k); }
  setAttribute(k: string, v: string) { this.attrs[k] = v; }
  get text(): string { return this.tag === "#text" ? this.data : this.children.map((c) => c.text).join(" "); }
  find(pred: (n: FNode) => boolean): FNode | null { if (pred(this)) return this; for (const c of this.children) { const f = c.find(pred); if (f) return f; } return null; }
}
const tick = (ms = 150) => new Promise((r) => setTimeout(r, ms));

test("the page script runs: every tab, a task page with approval and questions, and the document viewer render without error", async () => {
  const { PAGE } = await import("../ui/page.js");
  const js = PAGE.split("<script>")[1].split("</script>")[0];
  const gate = gated("page gate");
  wf.recordArtifact(gate, "plan", "# Plan v2\n\n## Steps\n\n- one **bold** step with `code`\n\n```\nblock\n```\n\n| a | b |\n");
  const ask = wf.createTask({ project_root: "/r", title: "page questions", source: "adhoc", flags: risky }).task_id;
  wf.recordArtifact(ask, "requirement", "# R\n\n## Open Questions\n\n1. Which queue?\n   - Suggested: the default one\n");
  await withActions(async (port) => {
    const nodes: Record<string, FNode> = {};
    const doc = { getElementById: (id: string) => (nodes[id] ??= new FNode("div")), createElement: (t: string) => new FNode(t), createTextNode: (t: string) => new FNode("#text", t) };
    const alerts: string[] = [];
    const fetchTo = (u: string, o?: any) => fetch(`http://127.0.0.1:${port}${u}`, o);
    new Function("document", "fetch", "location", "history", "setInterval", "confirm", "alert", "Node", js)(doc, fetchTo, { hash: `#token=${TOKEN}`, pathname: "/", search: "" }, { replaceState() {} }, () => 0, () => true, (m: string) => alerts.push(m), FNode);
    const main = () => nodes["main"].text;
    await tick();
    assert.match(main(), /Approvals waiting/);
    assert.match(main(), /In progress \(\d+\)/, "tasks that wait on nobody are still listed on the landing page");
    assert.doesNotMatch(main(), /Could not load/);
    for (const [tab, want] of [["tasks", /Tasks \(/], ["cost", /By task/], ["autopilot", /Decision log|No unattended run/]] as const) {
      nodes[`t-${tab}`].onclick(); await tick();
      assert.match(main(), want, tab);
      assert.doesNotMatch(main(), /Could not load/, tab);
    }
    nodes["t-tasks"].onclick(); await tick();
    const row = (title: string) => nodes["main"].find((n) => n.onclick && n.text.includes(title))!;
    row("page gate").onclick(); await tick();
    assert.match(main(), /Waiting for your approval/);
    assert.match(main(), /Approve version 2/);
    assert.doesNotMatch(main(), /Could not load/);
    nodes["main"].find((n) => n.onclick && n.text.includes("plan") && n.text.includes("version"))!.onclick(); await tick();
    assert.match(main(), /one\s+bold\s+step with\s+code/);
    assert.match(main(), /open in editor/);
    assert.doesNotMatch(main(), /Could not load/);
    nodes["t-tasks"].onclick(); await tick();
    row("page questions").onclick(); await tick();
    assert.match(main(), /Open questions \(requirement v1\)/);
    assert.match(main(), /use the suggestion: the default one/);
    assert.deepEqual(alerts, []);
  });
});

test("the dashboard page can be shown inside an editor panel: no frame-blocking headers, and it loads nothing from another site", async () => {
  await withServer(async (port) => {
    const headers = await new Promise<Record<string, string | string[] | undefined>>((ok, fail) => {
      request({ host: "127.0.0.1", port, path: "/" }, (res) => { res.resume(); res.on("end", () => ok(res.headers)); }).on("error", fail).end();
    });
    assert.equal(headers["x-frame-options"], undefined);
    const csp = String(headers["content-security-policy"]);
    assert.doesNotMatch(csp, /frame-ancestors/);
    assert.match(csp, /default-src 'self'/);
    const page = (await get(port, "/")).body;
    assert.doesNotMatch(page, /(src|href)=["']https?:\/\//);
  });
});
