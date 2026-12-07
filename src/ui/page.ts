/** The dashboard page: one HTML document with plain JS, served from memory. Text from tasks is always inserted as text, never as HTML. */
export const PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>SDLC Orchestrator</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
  body{font:14px/1.45 system-ui,sans-serif;margin:0;color:#1d2330;background:#f6f7f9}
  header{display:flex;gap:16px;align-items:center;padding:10px 20px;background:#fff;border-bottom:1px solid #dde1e8}
  header h1{font-size:16px;margin:0 8px 0 0}
  nav button{border:0;background:none;padding:6px 10px;font:inherit;cursor:pointer;border-radius:6px}
  nav button.on{background:#e8eefc;font-weight:600}
  main{max-width:1000px;margin:20px auto;padding:0 20px}
  section{background:#fff;border:1px solid #dde1e8;border-radius:8px;margin-bottom:16px}
  section h2{font-size:13px;text-transform:uppercase;letter-spacing:.04em;color:#5b6475;margin:0;padding:10px 14px;border-bottom:1px solid #eef0f4}
  .row{padding:9px 14px;border-bottom:1px solid #f1f2f5;cursor:pointer}
  .row:last-child{border-bottom:0}.row:hover{background:#fafbfd}
  .muted{color:#6b7385}.tag{display:inline-block;font-size:12px;padding:1px 7px;border-radius:10px;background:#eef0f4;margin-left:6px}
  .warn{background:#fff1d6}.bad{background:#fde4e4}.empty{padding:12px 14px;color:#6b7385}
  table{border-collapse:collapse;width:100%}td,th{text-align:left;padding:8px 14px;border-bottom:1px solid #f1f2f5}
  pre{white-space:pre-wrap;margin:0;padding:12px 14px;font-size:12.5px}
  select{font:inherit}
  button{font:inherit;padding:4px 12px;border-radius:6px;border:1px solid #2f5bd8;background:#2f5bd8;color:#fff;cursor:pointer}
  textarea{width:100%;box-sizing:border-box;font:inherit;margin-top:6px}.q label{display:block;margin-top:4px}
  .strip{display:flex;gap:4px;flex-wrap:wrap}.step{font-size:12px;padding:2px 9px;border-radius:10px;background:#eef0f4;color:#6b7385}
  .step.done{background:#dff3e4;color:#25613a}.step.cur{background:#2f5bd8;color:#fff}
  .doc{padding:6px 18px 14px}.md h2,.md h3,.md h4{margin:16px 0 6px}.md p{margin:6px 0}.md ul{margin:6px 0;padding-left:22px}
  pre.code{background:#f3f4f7;border-radius:6px;overflow:auto}code{background:#f3f4f7;padding:0 4px;border-radius:4px}
</style></head><body>
<header><h1>SDLC Orchestrator</h1>
  <nav><button id="t-inbox" class="on">Inbox</button><button id="t-tasks">Tasks</button><button id="t-cost">Cost</button><button id="t-stats">Process</button><button id="t-autopilot">Autopilot</button></nav>
  <span style="flex:1"></span><label class="muted">Repo <select id="repo"><option value="">all repos</option></select></label>
</header>
<main id="main"></main>
<script>
const $ = (id) => document.getElementById(id);
let tab = "inbox", open = null, doc = null;
function el(tag, props, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) { if (k === "class") e.className = v; else if (k === "onclick") e.onclick = v; else e.setAttribute(k, v); }
  for (const k of kids.flat()) e.append(k instanceof Node ? k : document.createTextNode(String(k ?? "")));
  return e;
}
const tag = (t, c) => el("span", { class: "tag " + (c || "") }, t);
const repoName = (r) => r.split(/[\\\\/]/).filter(Boolean).pop();
const api = async (p) => { const r = await fetch(p); if (!r.ok) throw new Error((await r.json()).error || r.status); return r.json(); };
const qs = () => ($("repo").value ? "?repo=" + encodeURIComponent($("repo").value) : "");

function taskRow(t, extra) {
  return el("div", { class: "row", onclick: () => { open = t.task_id; doc = null; render(); } },
    el("strong", {}, t.title), tag(t.stage), $("repo").value ? "" : tag(repoName(t.project_root)), extra || "");
}
function group(title, rows, empty) {
  return el("section", {}, el("h2", {}, title + " (" + rows.length + ")"), rows.length ? rows : el("div", { class: "empty" }, empty));
}
async function renderInbox(m) {
  const d = await api("/api/inbox" + qs());
  m.append(
    group("Approvals waiting", d.approvals.map((a) => taskRow(a, [tag("waiting " + a.waiting_hours + " h", "warn"), a.auto_approve_after_hours != null ? tag("auto-approves after " + a.auto_approve_after_hours + " h") : ""])), "Nothing to approve."),
    group("Open questions", d.questions.map((q) => el("div", { class: "row", onclick: () => { open = q.task_id; doc = null; render(); } },
      el("strong", {}, q.title), tag(q.stage), tag(q.count + " open", "warn"),
      ...q.questions.map((x) => el("div", { class: "muted" }, x.id + ". " + x.question + (x.suggested ? "  (suggested: " + x.suggested + ")" : ""))))), "No open questions."),
    group("Needs attention", d.attention.map((t) => taskRow(t, tag("retries: " + t.retry_count, "bad"))), "Nothing flagged."),
    group("Parked by an unattended run", d.parked.map((t) => taskRow(t, el("div", { class: "muted" }, t.reason))), "Nothing parked."));
  // the rest of the unfinished work, so an empty inbox still shows what is going on
  const waiting = new Set([...d.approvals, ...d.questions, ...d.attention, ...d.parked].map((t) => t.task_id));
  const rest = (await api("/api/tasks" + qs())).filter((t) => !waiting.has(t.task_id));
  const clear = !waiting.size;
  m.prepend(el("div", { class: "empty" }, clear ? "Nothing is waiting on you." + (rest.length ? " " + rest.length + " task" + (rest.length === 1 ? " is" : "s are") + " in progress, listed below." : " No unfinished tasks.") : ""));
  m.append(group("In progress", rest.map((t) => taskRow(t, [t.dispatch_status === "in-flight" ? tag("session running", "warn") : "", t.dispatch_status === "failed" ? tag("last session failed", "bad") : ""])), "No other unfinished tasks."));
}
async function renderTasks(m) {
  const rows = await api("/api/tasks" + qs());
  const body = rows.map((t) => el("tr", { class: "row", onclick: () => { open = t.task_id; doc = null; render(); } },
    el("td", {}, t.title), el("td", {}, t.stage), el("td", {}, [t.needs_attention ? "attention " : "", t.dispatch_status === "in-flight" ? "running " : "", t.parked_reason ? "parked" : ""].join("")),
    el("td", { class: "muted" }, repoName(t.project_root)), el("td", { class: "muted" }, t.updated_at.slice(0, 16).replace("T", " "))));
  m.append(el("section", {}, el("h2", {}, "Tasks (" + rows.length + ")"),
    rows.length ? el("table", {}, el("tr", {}, ["Title", "Stage", "Flags", "Repo", "Updated"].map((h) => el("th", {}, h))), body) : el("div", { class: "empty" }, "No tasks.")));
}

// Markdown to DOM, text only: headings, lists, fenced code, tables as preformatted text, **bold** and inline code.
const BT = String.fromCharCode(96), FENCE = new RegExp("^" + BT + BT + BT);
const SPLIT = new RegExp("(" + BT + "[^" + BT + "]+" + BT + "|[*][*][^*]+[*][*])");
function inline(parent, text) {
  for (const part of text.split(SPLIT)) {
    if (part.startsWith(BT) && part.endsWith(BT) && part.length > 2) parent.append(el("code", {}, part.slice(1, -1)));
    else if (part.startsWith("**") && part.endsWith("**") && part.length > 4) parent.append(el("strong", {}, part.slice(2, -2)));
    else parent.append(part);
  }
  return parent;
}
function markdown(text) {
  const root = el("div", { class: "md" });
  const lines = text.split(/\\r?\\n/);
  let i = 0, list = null, para = null;
  const flush = () => { list = null; para = null; };
  while (i < lines.length) {
    const l = lines[i];
    if (FENCE.test(l)) { flush(); const code = []; i++; while (i < lines.length && !FENCE.test(lines[i])) code.push(lines[i++]); i++; root.append(el("pre", { class: "code" }, code.join("\\n"))); continue; }
    if (/^\\s*\\|/.test(l)) { flush(); const rows = []; while (i < lines.length && /^\\s*\\|/.test(lines[i])) rows.push(lines[i++]); root.append(el("pre", { class: "code" }, rows.join("\\n"))); continue; }
    const h = /^(#{1,6})\\s+(.*)$/.exec(l);
    if (h) { flush(); root.append(inline(el("h" + Math.min(h[1].length + 1, 6), {}), h[2])); i++; continue; }
    const li = /^\\s*(?:[-*]|\\d+[.)])\\s+(.*)$/.exec(l);
    if (li) { para = null; if (!list) { list = el("ul", {}); root.append(list); } list.append(inline(el("li", {}), li[1])); i++; continue; }
    if (!l.trim()) { flush(); i++; continue; }
    list = null;
    if (!para) { para = el("p", {}); root.append(para); } else para.append(" ");
    inline(para, l.trim()); i++;
  }
  return root;
}
const when = (t) => (t || "").slice(0, 16).replace("T", " ");
function strip(stages, current, history) {
  const seen = new Set((history || []).map((h) => h.to_stage));
  return el("div", { class: "strip" }, stages.map((s) => el("span", { class: "step " + (s === current ? "cur" : seen.has(s) ? "done" : "") }, s)));
}
async function renderDoc(m, id, d) {
  const x = await api("/api/tasks/" + encodeURIComponent(id) + "/documents/" + encodeURIComponent(doc.stage) + (doc.version ? "?version=" + doc.version : ""));
  const pick = el("select", { onchange: (e) => { doc.version = Number(e.target.value); render(); } },
    x.versions.map((v) => { const o = el("option", { value: v.version }, "v" + v.version + "  " + when(v.created_at) + (v.platform ? "  " + v.platform : "")); if (v.version === x.version) o.selected = true; return o; }));
  m.append(el("section", {}, el("h2", {}, el("a", { href: "#", onclick: (e) => { e.preventDefault(); doc = null; render(); } }, "< " + d.task.title), "  " + x.stage + " document"),
    el("div", { class: "row" }, "Version ", pick, x.skill_version ? tag(x.skill_version) : "", "  ", el("a", { href: "vscode://file/" + encodeURI(x.path.split("\\\\").join("/")) }, "open in editor")),
    el("div", { class: "doc" }, markdown(x.content))));
}

// Actions: only when the page was opened with the token from the printed URL and the server allows them.
let token = null, canAct = false, editing = false;
async function post(path, body) {
  const r = await fetch(path, { method: "POST", headers: { "content-type": "application/json", "x-ui-token": token }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || r.status);
  return j;
}
async function act(fn) {
  try { await fn(); } catch (e) { alert(e.message); }
  editing = false; render();
}
function approvalBox(d) {
  const docs = d.documents.find((x) => x.stage === d.gate.stage);
  const version = docs ? docs.versions[docs.versions.length - 1].version : 0;
  return el("section", {}, el("h2", {}, "Waiting for your approval"),
    el("div", { class: "row" }, "The " + d.gate.stage + " document (version " + version + ") needs a human approval before the task can move on. ",
      el("a", { href: "#", onclick: (e) => { e.preventDefault(); doc = { stage: d.gate.stage, version }; render(); } }, "Read it first"), "  ",
      el("button", { onclick: () => { if (confirm("Approve the " + d.gate.stage + " (version " + version + ") of this task?")) act(() => post("/api/tasks/" + encodeURIComponent(open) + "/approve", { stage: d.gate.stage, version })); } }, "Approve version " + version)));
}
function questionsBox(d) {
  const q = d.questions;
  const fields = q.questions.map((x) => {
    const box = el("textarea", { rows: "2", placeholder: "Your answer" });
    const use = x.suggested ? el("input", { type: "checkbox" }) : null;
    box.oninput = () => { editing = true; if (use) use.checked = false; };
    if (use) use.onchange = () => { editing = true; if (use.checked) box.value = ""; };
    return { id: x.id, box, use, node: el("div", { class: "row q" }, el("strong", {}, x.id + ". " + x.question), x.why ? el("div", { class: "muted" }, x.why) : "",
      x.suggested ? el("label", { class: "muted" }, use, " use the suggestion: " + x.suggested) : "", box) };
  });
  return el("section", {}, el("h2", {}, "Open questions (" + q.stage + " v" + q.version + ")"), fields.map((f) => f.node),
    el("div", { class: "row" }, el("button", { onclick: () => {
      const answers = fields.filter((f) => f.box.value.trim()).map((f) => ({ id: f.id, answer: f.box.value.trim() }));
      const accept_suggested = fields.filter((f) => f.use && f.use.checked).map((f) => f.id);
      if (!answers.length && !accept_suggested.length) return alert("Answer at least one question.");
      act(() => post("/api/tasks/" + encodeURIComponent(open) + "/answers", { stage: q.stage, version: q.version, answers, accept_suggested }));
    } }, "Record answers"), el("span", { class: "muted" }, "  Answered questions move to the document's Decisions as a new version.")));
}
async function renderDetail(m) {
  const d = await api("/api/tasks/" + encodeURIComponent(open));
  const t = d.task;
  if (doc) return renderDoc(m, open, d);
  const goto = (id) => () => { open = id; doc = null; render(); };
  m.append(el("section", {}, el("h2", {}, el("a", { href: "#", onclick: (e) => { e.preventDefault(); open = null; render(); } }, "< back"), "  ", t.title),
    el("div", { class: "row" }, strip(d.stages, t.stage, t.history)),
    el("div", { class: "row" }, tag(t.branch || "no branch"), t.needs_attention ? tag("needs attention", "bad") : "", t.parked_reason ? tag("parked: " + t.parked_reason, "warn") : "", tag("retries " + t.retry_count),
      d.gate ? tag("waiting for approval " + d.gate.waiting_hours + " h", "warn") : "", d.dispatch ? tag(d.dispatch.kind + " " + d.dispatch.status + " on " + d.dispatch.platform + (d.dispatch.duration_ms ? " (" + Math.round(d.dispatch.duration_ms / 1000) + " s)" : "")) : ""),
    el("div", { class: "row" }, "Cost: ", d.cost.usage.dispatches ? d.cost.usage.dispatches + " sessions, " + tokens(d.cost.usage.input_tokens + d.cost.usage.output_tokens) + " tokens (" + exactness(d.cost.usage) + ")" + (d.cost.usage.cost_usd ? ", " + money(d.cost.usage.cost_usd) : "") : "no finished sessions", d.cost.budget ? el("div", { class: d.cost.budget.exceeded ? "bad" : "muted" }, d.cost.budget.message) : ""),
    el("div", { class: "row muted" }, "Next: ", d.transitions.map((x) => x.stage + (x.allowed ? "" : " (blocked: " + x.blocked_by + ")")).join(", ") || "none")));
  if (canAct && d.gate) m.append(approvalBox(d));
  if (canAct && d.questions && d.questions.questions.length) m.append(questionsBox(d));
  m.append(group("Documents", d.documents.map((x) => { const last = x.versions[x.versions.length - 1]; return el("div", { class: "row", onclick: () => { doc = { stage: x.stage }; render(); } }, el("strong", {}, x.stage), tag(x.versions.length + " version" + (x.versions.length === 1 ? "" : "s")), el("span", { class: "muted" }, last ? "  latest " + when(last.created_at) : "")); }), "No documents yet."));
  if (t.children.length) m.append(group("Parts", t.children.map((c) => el("div", { class: "row", onclick: goto(c.task_id) }, el("strong", {}, c.title), c.needs_attention ? tag("needs attention", "bad") : "", strip(d.stages, c.stage, [])))));
  if (t.changes && t.changes.length) m.append(group("Change requests", t.changes.map((c) => el("div", { class: "row" }, c.request, c.affects ? el("div", { class: "muted" }, "affects: " + c.affects) : ""))));
  if (d.reviews.length) m.append(group("Review cycles", d.reviews.map((r) => el("div", { class: "row" }, el("strong", {}, "Cycle " + r.cycle), tag(r.verdict, r.verdict === "approve" ? "" : "warn"), r.action ? tag(r.action) : "", el("span", { class: "muted" }, "  " + when(r.created_at)), r.findings ? el("details", {}, el("summary", {}, "findings"), el("pre", {}, r.findings)) : ""))));
  m.append(el("section", {}, el("h2", {}, "History"), el("pre", {}, t.history.map((h) => when(h.created_at) + "  " + (h.from_stage || "-") + " -> " + h.to_stage + "  " + (h.reason || "")).join("\\n"))));
}

const money = (n) => "$" + n.toFixed(2);
const tokens = (n) => n >= 1e6 ? (n / 1e6).toFixed(1) + "M" : n >= 1e3 ? Math.round(n / 1e3) + "k" : String(n);
function exactness(r) { return r.dispatches && r.reported === r.dispatches ? "reported" : r.reported ? r.reported + " of " + r.dispatches + " reported" : "estimate, lower bound"; }
function usageCells(r) { return [el("td", {}, r.dispatches), el("td", {}, tokens(r.input_tokens) + " in / " + tokens(r.output_tokens) + " out"), el("td", {}, r.cost_usd ? money(r.cost_usd) : "n/a"), el("td", { class: "muted" }, exactness(r)), el("td", { class: "muted" }, Math.round(r.duration_ms / 1000) + " s")]; }
const USAGE_HEAD = ["Sessions", "Tokens", "Cost", "Numbers", "Time"];
let days = "";
async function renderCost(m) {
  const d = await api("/api/usage" + (days ? "?days=" + days : ""));
  const pick = el("select", { onchange: (e) => { days = e.target.value; render(); } }, [["", "all time"], ["7", "last 7 days"], ["30", "last 30 days"]].map(([v, l]) => { const o = el("option", { value: v }, l); if (v === days) o.selected = true; return o; }));
  const bucket = (title, obj) => el("section", {}, el("h2", {}, title), Object.keys(obj).length
    ? el("table", {}, el("tr", {}, ["", ...USAGE_HEAD].map((h) => el("th", {}, h))), Object.entries(obj).map(([k, r]) => el("tr", {}, el("td", {}, k), usageCells(r)))) : el("div", { class: "empty" }, "None."));
  const rows = d.tasks.filter((t) => !$("repo").value || t.project_root === $("repo").value);
  m.append(el("section", {}, el("h2", {}, "Cost  ", pick),
    el("table", {}, el("tr", {}, USAGE_HEAD.map((h) => el("th", {}, h))), el("tr", {}, usageCells(d.total))),
    el("div", { class: "row muted" }, d.note)),
    el("section", {}, el("h2", {}, "By task (" + rows.length + ")"), rows.length ? el("table", {}, el("tr", {}, ["Task", "Stage", ...USAGE_HEAD].map((h) => el("th", {}, h))),
      rows.map((t) => el("tr", { class: "row", onclick: () => { open = t.task_id; doc = null; render(); } }, el("td", {}, t.title), el("td", {}, t.stage || ""), usageCells(t)))) : el("div", { class: "empty" }, "No finished sessions.")),
    bucket("By kind of session", d.by_kind), bucket("By platform", d.by_platform));
}
async function renderStats(m) {
  const s = await api("/api/stats?days=" + (days || "0") + ($("repo").value ? "&repo=" + encodeURIComponent($("repo").value) : ""));
  const pick = el("select", { onchange: (e) => { days = e.target.value; render(); } }, [["", "all time"], ["7", "last 7 days"], ["30", "last 30 days"]].map(([v, l]) => { const o = el("option", { value: v }, l); if (v === days) o.selected = true; return o; }));
  const pc = (r) => (r === null ? "no data" : Math.round(r * 100) + "%");
  m.append(el("section", {}, el("h2", {}, "Process  ", pick),
    el("div", { class: "row" }, "Tasks: " + s.tasks.total + " (" + s.tasks.done + " done, " + s.tasks.open + " open, " + s.tasks.bugs + " bug)"),
    el("div", { class: "row" }, s.cycle_hours.count ? "Created to done: median " + s.cycle_hours.median + " h, 90th percentile " + s.cycle_hours.p90 + " h" : "Created to done: no finished task yet"),
    el("div", { class: "row" }, "AI review passed the first time: " + pc(s.review.rate) + " (" + s.review.first_pass + " of " + s.review.tasks + ")"),
    el("div", { class: "row" }, "CI passed the first time: " + pc(s.ci.rate) + " (" + s.ci.first_pass + " of " + s.ci.tasks + "), " + s.ci.retries + " re-run(s)"),
    el("div", { class: "row" }, "Test retries per task: " + (s.retries_per_task === null ? "-" : s.retries_per_task))),
    el("section", {}, el("h2", {}, "Hours in each stage"), s.stage_hours.length
      ? el("table", {}, el("tr", {}, ["Stage", "Median", "90th pct", "Stays"].map((h) => el("th", {}, h))), s.stage_hours.map((x) => el("tr", {}, el("td", {}, x.stage), el("td", {}, x.median), el("td", {}, x.p90), el("td", {}, x.stays))))
      : el("div", { class: "empty" }, "No finished stage yet.")));
}
let runId = "latest";
async function renderAutopilot(m) {
  const runs = await api("/api/autopilot/runs");
  if (!runs.length) { m.append(el("section", {}, el("h2", {}, "Autopilot"), el("div", { class: "empty" }, "No unattended run yet. Start one with: sdlc-orchestrator autopilot start --repo <path>"))); return; }
  const r = await api("/api/autopilot/runs/" + encodeURIComponent(runId));
  const pick = el("select", { onchange: (e) => { runId = e.target.value; render(); } }, runs.map((x) => { const o = el("option", { value: x.run_id }, when(x.started_at) + "  " + repoName(x.project_root) + "  " + x.status); if (x.run_id === r.run.run_id) o.selected = true; return o; }));
  const run = r.run, b = r.budget;
  m.append(el("section", {}, el("h2", {}, "Run  ", pick),
    el("div", { class: "row" }, tag(r.live ? "live" : run.status, r.live ? "warn" : ""), tag(repoName(run.project_root)), run.deadline ? tag("deadline " + when(run.deadline)) : "", run.end_reason ? tag(run.end_reason) : "",
      tag("sessions " + b.used + " of " + b.max), tag("agent turns " + b.turns_used + " of " + b.turns_max, b.exhausted ? "bad" : "")),
    el("div", { class: "row" }, Object.entries(r.counts).filter(([, n]) => n).map(([k, n]) => tag(k + " " + n)))));
  m.append(group("Tasks in this run", r.tasks.map((t) => el("div", { class: "row", onclick: () => { open = t.task_id; doc = null; render(); } },
    el("strong", {}, t.title), tag(t.outcome, t.outcome === "parked" ? "warn" : ""), tag(t.stage), t.pr_number ? tag("PR #" + t.pr_number) : "",
    t.parked ? el("div", { class: "muted" }, t.parked.reason + (t.parked.question ? "  Question: " + t.parked.question : "") + (t.parked.suggested_answer ? "  (the run would have chosen: " + t.parked.suggested_answer + ")" : "")) : "",
    ...t.decisions.map((x) => el("div", { class: "muted" }, when(x.created_at) + "  " + x.summary)))), "No tasks."));
  m.append(el("section", {}, el("h2", {}, "Decision log (latest " + r.log.length + ")"), r.log.length ? el("pre", {}, r.log.map((x) => when(x.created_at) + "  " + x.kind.padEnd(9) + x.summary).join("\\n")) : el("div", { class: "empty" }, "Nothing logged.")));
}
async function render(fromTimer) {
  if (fromTimer === true && editing) return;
  if (fromTimer !== true) editing = false;
  const m = $("main");
  try { const next = el("div"); await (open ? renderDetail(next) : tab === "inbox" ? renderInbox(next) : tab === "tasks" ? renderTasks(next) : tab === "cost" ? renderCost(next) : tab === "stats" ? renderStats(next) : renderAutopilot(next)); m.replaceChildren(next); }
  catch (e) { m.replaceChildren(el("div", { class: "empty" }, "Could not load: " + e.message)); }
}
const TABS = ["inbox", "tasks", "cost", "stats", "autopilot"];
for (const t of TABS) $("t-" + t).onclick = () => { tab = t; open = null; doc = null; for (const x of TABS) $("t-" + x).className = tab === x ? "on" : ""; render(); };
$("repo").onchange = render;
(async () => {
  const m = /(?:^|[#&])token=([0-9a-f]+)/.exec(location.hash);
  if (m) { token = m[1]; history.replaceState(null, "", location.pathname + location.search); canAct = !!(await api("/api/session")).actions; }
  for (const r of await api("/api/repos")) $("repo").append(el("option", { value: r }, repoName(r)));
  render(); setInterval(() => render(true), 5000);
})();
</script></body></html>`;
