# AI-Assisted SDLC Orchestrator

Turn a Jira ticket or a plain description into reviewed, tested code. An AI **manages the process**, separate AI sessions **do the work**, and servers **enforce the rules**. You chat with an orchestrator agent in GitHub Copilot CLI, Claude Code or Cursor, and decide only the risky parts.

## The workflow and its components

```mermaid
flowchart LR
    S([Story]) --> T["Triage"]
    T -->|small| I
    T -->|risky or vague| R["Requirement"] --> D["Design"] --> P["Plan"] --> G{"Approve?"}
    G --> I["Implementation"] --> Te["Test"] --> Rv["Review"] --> CI["CI and PR feedback"] --> Done([Done])
    T -.->|"big story"| BD["Split into parts"] -.-> R
```

```mermaid
flowchart LR
    You([You]) -- chat --> Orch["Orchestrator agent<br/>prompt + skills"]
    Orch --> WF["workflow-state server<br/>stages, gates, documents"]
    Orch --> DP["dispatch server<br/>starts and checks workers"]
    Orch --> EXT["Jira, GitHub, Sonar, database<br/>(your MCP servers, optional)"]
    WF --- Pol[("policy.json<br/>settings, options, hooks")]
    DP -- starts --> W["Worker AI sessions<br/>read-only analysis, coding"]
    W --> Repo[("Your repo<br/>task branches only")]
```

| Stage | Who does it | What the server enforces |
|---|---|---|
| **Triage** | Orchestrator agent rates the story; a worker measures the repo | Heavy or light path from policy thresholds |
| **Requirement, design, plan** | Fresh read-only worker session per stage, writing a Markdown document you can edit | Read-only sessions; requirement needs testable criteria and no open question; the Test Plan labels each test by level (option); risky plans stop at an approval gate |
| **Implementation** | Coding worker on a task branch, never `main` | Optional frozen failing tests first, scope check, secret scan; a bug needs a recorded failing test |
| **Test** | Your test command | Retry limit, then the task needs you |
| **Review** | Independent AI review, after lint, typecheck and a security pass | Verdict and fix loop with a limit |
| **CI and PR feedback** | You choose what to fix from reviewer, Copilot and Sonar comments | Required checks must pass (options `ci_gate`, `pr_feedback`); only you waive them |
| **Done** | You merge | Nothing is merged or pushed for you |

| Component | Role | Where |
|---|---|---|
| **Orchestrator agent** | Picks the next step, asks you for decisions, never edits files | `orchestrator-agent/` (prompt, playbooks) |
| **Skills** | What each worker session writes | `orchestrator-agent/skills/` |
| **`workflow-state` and `dispatch` servers** | Hold the state and enforce every rule | `src/plugins/sdlc/workflow`, `src/plugins/sdlc/dispatch`, `src/mcp` |
| **Policy, settings, options, hooks** | Gates, retries, AI and models, opt-in steps, your own checks | `policy.json`, `config.json` |
| **Autopilot, dashboard** | Unattended runs; a local page for inbox, tasks, cost, process numbers | `autopilot`, `ui` |

Stages hand over through documents, not chat history, so a new chat can `continue 2` or `resume PROJ-123` at any time. Gates, frozen tests and the scope check live in the servers, not in a prompt. More: [docs/workflow.md](docs/workflow.md), [docs/architecture.md](docs/architecture.md).

## Quick start

**Needs:** Node 22.5+, Git, a chat tool with MCP support (Copilot CLI, Claude Code or Cursor), and the CLI of the AI that does the dispatched work, installed and signed in.

```
npm install && npm run build && npm link     # keep this folder where it is: the tools point at it
sdlc-orchestrator setup --repo D:/work/ProjectA
```

The wizard registers the repo and asks which AI and model, how tests run, the coding and security checks, the CI gate, PR feedback and database structure. It shows every change next to the current value and writes **nothing until you confirm**; its last question installs the agent for your chat tool. Then start a **new** chat, select the **sdlc-orchestrator** agent (Cursor: `@sdlc-orchestrator`) and say `hi`.

The dispatched model is a separate setting: every stage runs in its own CLI session with its own model and billing, so pin it in the wizard rather than let the CLI pick a costlier default. Try one small story first. Every command and setting: [docs/cli.md](docs/cli.md).

Settings are stored in `~/.ai-sdlc-orchestrator/config.json`. An example that sends analysis and review to Claude and leaves everything else on Cursor:

```json
{
  "default_platform": "cursor",
  "platforms": {
    "cursor": { "model": "composer-2.5" },
    "claude": { "model": "claude-sonnet-5-5" }
  },
  "projects": {
    "D:/work/ProjectA": {
      "test_command": "npm test",
      "worktree": true,
      "triage":   { "platform": "claude", "model": "claude-sonnet-5-5" },
      "analysis": { "platform": "claude", "model": "claude-sonnet-5-5" },
      "review":   { "platform": "claude", "model": "claude-sonnet-5-5" }
    }
  }
}
```

Each role (`triage`, `analysis`, `coding`, `test`, `review`) is set on its own. A role with no entry uses `default_platform` and that platform's model, so triage needs its own entry. The same from the CLI: `config set analysis.platform claude --repo D:/work/ProjectA`. Details: [docs/configuration.md](docs/configuration.md).

## Use it

Talk naturally. Every reply ends with numbered options; answer with the number or the words.

```
Work on D:/work/ProjectA: add retry with backoff to the email sender
start jira PROJ-123
fix this bug: ...      a failing test is written and frozen first
what's open?           continue 2   |   resume PROJ-123   |   show the plan   |   remove 2
```

While you are away, `sdlc-orchestrator autopilot start --repo D:/work/ProjectA --hours 8` works the queue within your policy and parks the rest ([autonomous-mode.md](docs/autonomous-mode.md)). `sdlc-orchestrator ui` opens the dashboard, `tasks stats` shows where time goes.

## Change the workflow

Pick the lightest change that does the job:

| You want | Change |
|---|---|
| Another AI, model, test command or stricter checks | A **setting**: `sdlc-orchestrator setup` or `config set` |
| An optional step on or off | An **option**: `features set <option>=on --repo <path>` |
| More or fewer approvals, other retry limits | The **policy**: `policy.json` (a bad edit is refused) |
| A check of your own before a step | A **hook**: `hooks add` |
| What a worker writes, or how the agent talks | A **skill** or the **system prompt**: edit, `evals check`, `install` again |
| A rule that must always hold | **Code** in the server, with a test. A sentence in a prompt is a request, not a rule |

Step by step, including where a new rule, tool or option goes: [docs/workflow.md](docs/workflow.md#changing-the-workflow).

## Documentation

| Read this | When |
|---|---|
| [docs/cli.md](docs/cli.md) | Every command, the setup wizard, settings keys, what `install` writes, updating |
| [docs/workflow.md](docs/workflow.md) | A story step by step, the components, how to change the workflow |
| [docs/lifecycle-workflow.md](docs/lifecycle-workflow.md) | The full lifecycle (Jira, build, PR, CI, deploy, bugs): what is built and what is not |
| [docs/configuration.md](docs/configuration.md) | Files, worktrees, branches, models, review, options, policy |
| [docs/hooks.md](docs/hooks.md), [docs/autonomous-mode.md](docs/autonomous-mode.md) | Commands at workflow events; unattended runs |
| [docs/security.md](docs/security.md), [docs/cost-and-evals.md](docs/cost-and-evals.md) | Redaction and worker limits; token use, budgets, skill evals |
| [docs/working-with-the-agent.md](docs/working-with-the-agent.md), [docs/troubleshooting.md](docs/troubleshooting.md) | Phrasing and cost tips; symptoms and fixes |
| [docs/features.md](docs/features.md), [docs/architecture.md](docs/architecture.md), [docs/mcp-servers.md](docs/mcp-servers.md) | Feature list; how it fits together; every tool |
| [docs/knowledge-pipeline.md](docs/knowledge-pipeline.md), [docs/learnings.md](docs/learnings.md) | Project knowledge and team notes |
| [AGENTS.md](AGENTS.md) | Rules for AI assistants and contributors (open work is in the GitHub issues) |

State lives under `~/.ai-sdlc-orchestrator/` (override with `SDLC_DATA_DIR`): config, policy, the task database, stage documents, learnings and dispatch records.

## Development

`npm run build` compiles to `dist/`; `npm test` builds, runs every test and `evals check`. The source is layered (interfaces, domains, stores and settings, shared; a module imports only from its own layer or below): [architecture.md](docs/architecture.md#code-layers). The Copilot CLI and Cursor adapters have been run against the real CLIs; the Claude Code adapter follows that tool's documented flags but has not been verified against it.
