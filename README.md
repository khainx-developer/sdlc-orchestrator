# AI-Assisted SDLC Orchestrator

[![ci](https://github.com/khainx-developer/sdlc-orchestrator/actions/workflows/ci.yml/badge.svg)](https://github.com/khainx-developer/sdlc-orchestrator/actions/workflows/ci.yml) [![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

An open-source orchestration platform for structured AI-assisted software development workflows.

Turn a Jira ticket, a GitHub issue or a plain description into reviewed, tested code on a branch. An AI **manages the process**, separate AI sessions **do the work**, and servers **enforce the rules**. You chat with an orchestrator agent in GitHub Copilot CLI, Claude Code or Cursor, and decide only the risky parts.

New here? Read [What it is](#what-it-is-and-what-it-is-not), then [The idea](#the-idea), do [Set up](#set-up-once), then follow [Your first story](#your-first-story). The rest is reference. Status: early (version 0.1.0, a pre-release). See [Project status](#project-status).

## What it is, and what it is not

| Kind of tool | What it does | How this project differs |
|---|---|---|
| A standalone AI coding assistant | Reads and edits code in one session you steer | This project does not write code itself. It starts assistants (Copilot CLI, Claude Code, Cursor, Codex CLI, or your own command) as workers and controls when and with what input |
| An AI agent framework | A library for building agents and tool loops | This is not a library to build agents with. It is a ready control plane for one process, software delivery, with the stages and rules already defined |
| An SDLC orchestration platform (this project) | Tracks a task through assess, requirement, design, plan, implementation, test and review; stores the state; enforces gates | It sits above the assistants. Which assistant you use, and which one is best, is your choice |

This is a difference in role, not a claim that one is better. You can use this project with the same assistants you use on their own.

### Problems it addresses

- **Several AI sessions across one task.** Each stage runs in its own fresh session, so no one chat has to hold everything.
- **State between stages.** Task state is kept in a local SQLite database and each stage writes a versioned Markdown document the next stage reads ([ADR 0001](docs/decisions/0001-sqlite-state.md), [ADR 0002](docs/decisions/0002-markdown-stage-documents.md)).
- **Requirements, design, plan, code and review kept apart.** Each has its own skill, document and session.
- **Human approval at the risky points.** Requirements, designs, risky plans, open questions and CI waivers need your decision. The server refuses the next step until you give it.
- **More than one AI CLI.** Chat host and worker platform are chosen separately, with model groups that fall back when a platform hits a usage limit.
- **Predictability and audit.** Retries and review loops have limits, the scope of a change is checked against the plan, review runs read-only, and task history, documents and dispatch records are kept on disk.

### What the source confirms

| Capability | Where |
|---|---|
| Two MCP servers, `workflow-state` (stages, gates, documents) and `dispatch` (starts and checks worker sessions) | `src/mcp/`, [docs/mcp-servers.md](docs/mcp-servers.md) |
| Approval gates, requirement gate, test-level gate, retry and review-loop limits | `src/plugins/sdlc/workflow`, [docs/workflow.md](docs/workflow.md) |
| Read-only analysis sessions, enforced by the platform CLI where possible and by a git check afterwards | `src/plugins/sdlc/dispatch`, [docs/security.md](docs/security.md) |
| Scope check against the plan, optional frozen tests first, secret scan of output | [docs/workflow.md](docs/workflow.md#5-implementation) |
| Independent AI review, with a lint, typecheck and security pass first, and graded findings | [docs/workflow.md](docs/workflow.md#6-test-retry-and-review), [ADR 0008](docs/decisions/0008-read-only-ai-review.md) |
| CI gate and PR feedback handling (both opt-in) | [docs/workflow.md](docs/workflow.md#7-ci-gate-option-ci_gate) |
| Adapters for Copilot CLI, Claude Code, Cursor and Codex CLI (worker only, unverified), plus custom commands, and an optional Docker runtime | `src/ai-runtime-adapter`, [docs/configuration.md](docs/configuration.md) |
| Secret redaction of prompts, an untrusted-content warning, and hooks that can only refuse a step | `src/config/redact.ts`, [docs/hooks.md](docs/hooks.md) |
| CLI (`sdlc-orchestrator`), local dashboard, unattended autopilot, cost and usage reports | [docs/cli.md](docs/cli.md), [docs/dashboard.md](docs/dashboard.md), [docs/autonomous-mode.md](docs/autonomous-mode.md) |

## The idea

A single AI chat that plans, codes, tests and reviews in one long conversation drifts, forgets and skips steps. This tool splits the job in three, so each part does what it is good at:

| Part | What it is | Why it is separate |
|---|---|---|
| **The orchestrator agent** (the chat you talk to) | Picks the next step, asks you for decisions, explains in plain words. It never edits files and never analyses deeply | A small agent stays cheap and focused |
| **Worker sessions** (separate AI CLI processes) | One fresh session per stage: requirement, design, plan, coding, review. Analysis sessions are read-only | Each stage starts with a clean context and its own model |
| **The servers** (`workflow-state`, `dispatch`) | Hold the task state and **enforce the rules**: gates, read-only analysis, scope check, frozen tests, retry limits | A rule in code cannot be talked around. A sentence in a prompt can |

Four things to remember:

1. **Stages hand over through documents, not chat history.** Each stage writes a Markdown file you can open and edit. The next stage reads it. That is why you can close the chat and later say `continue 2` or `resume PROJ-123`.
2. **You decide the risky parts.** You answer open questions, approve the requirement and design, approve risky plans, and merge. Nothing is merged or pushed for you, and nothing is written to `main`.
3. **The path depends on the size of the story.** A small, reversible change goes straight to coding. A risky or vague one gets requirement, design and plan first, and an approval gate before any code.
4. **Every reply ends with numbered options.** Answer with the number or in your own words. There is nothing to memorise.

## The workflow and its components

```mermaid
flowchart LR
    S([Story]) --> A["Assess<br/>(small model)"] --> T["Triage and route"]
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
    WF -. "assessment: difficulty, risk" .-> Tier{"Pick tier<br/>(code, with floors)"}
    Tier -- small --> GS[("small group")]
    Tier -- medium --> GM[("medium group")]
    Tier -- large --> GL[("large group")]
    GS & GM & GL -. "model and platform" .-> DP
    Orch --> EXT["Jira, GitHub, Sonar, database<br/>(your MCP servers, optional)"]
    WF --- Pol[("policy.json<br/>settings, options, hooks")]
    DP -- starts --> W["Worker AI sessions<br/>read-only analysis, coding"]
    W --> Repo[("Your repo<br/>task branches only")]
```

| Stage | Who does it | What you do | What the server enforces |
|---|---|---|---|
| **Assess** | A read-only session on the `small` model group rates difficulty and risk, and may rewrite the request for your approval | Approve or edit a rewrite | No session starts before the assessment is recorded; breaking, irreversible or unassessed work always goes to `large` |
| **Triage and route** | Orchestrator agent rates the story; a worker measures the repo | Describe the story | Heavy or light path from policy thresholds, or the route chosen from the assessment |
| **Requirement, design, plan** | Fresh read-only worker session per stage, writing a Markdown document | Answer open questions, confirm or revise each document, approve a risky plan | Read-only sessions; requirement needs testable criteria and no open question; the Test Plan labels each test by level (option); risky plans stop at an approval gate |
| **Implementation** | Coding worker on a task branch, never `main` | Look at what changed | Optional frozen failing tests first, scope check, secret scan; a bug needs a recorded failing test |
| **Test** | Your test command | Step in only if retries run out | Retry limit, then the task needs you |
| **Review** | Independent AI review, after lint, typecheck and a security pass | Decide whether to send findings back | Verdict and fix loop with a limit |
| **CI and PR feedback** | The agent reads checks and comments | Choose what to fix | Required checks must pass (options `ci_gate`, `pr_feedback`); only you waive them |
| **Done** | | Merge it yourself | Nothing is merged or pushed for you |

| Component | Role | Where |
|---|---|---|
| **Orchestrator agent** | Picks the next step, asks you for decisions, never edits files | `orchestrator-agent/` (prompt, playbooks) |
| **Skills** | What each worker session writes | `orchestrator-agent/skills/` |
| **`workflow-state` and `dispatch` servers** | Hold the state and enforce every rule | `src/plugins/sdlc/workflow`, `src/plugins/sdlc/dispatch`, `src/mcp` |
| **Policy, settings, options, hooks** | Gates, retries, routes, opt-in steps, your own checks | `policy.json`, `config.json` |
| **Model tiers** | Three model groups, `small`, `medium` and `large`. The assessment picks the tier for every worker session, so no kind of work is tied to a model | `model_groups` in `config.json`, `src/shared/tier.ts` |
| **Autopilot, dashboard** | Unattended runs; a local page for inbox, tasks, cost, process numbers | `autopilot`, `ui` |

More: [docs/workflow.md](docs/workflow.md), [docs/architecture.md](docs/architecture.md).

### What is built and what is not

Built: triage, requirement, design, plan, approval gate, implementation, tests, security checks, independent review, the CI gate and PR feedback (both opt-in), bug fixes with a proved failing test, GitHub issues or Jira as the ticket source, and unattended runs.

Not built yet: pulling and pushing Confluence pages, creating Jira stories, release notes, and deploy (staging, verify and production). The browser verification step is built but optional. The Claude Code worker adapter has been run against the real CLI on Windows only (see [Development](#development)). The full list with status is in [docs/lifecycle-workflow.md](docs/lifecycle-workflow.md).

## Set up once

### 1. Check what you need

- **Node 22.5 or newer** and **Git**.
- **A chat tool with MCP support:** GitHub Copilot CLI, Claude Code or Cursor. This is where you talk to the orchestrator.
- **The CLI of the AI that does the dispatched work**, installed and signed in (Copilot CLI, Claude Code, Cursor's agent or Codex CLI, which has not been run against the real CLI). It can be the same tool as your chat or another one.
- **A local clone of the repo you want to work on**, with a test command that runs.

### 2. Install the tool

```
npm install && npm run build && npm link
```

Keep this folder where it is: the chat tool's config points at it. Check that the command works: `sdlc-orchestrator --help`.

### 3. Register your repo with the wizard

```
sdlc-orchestrator setup --repo D:/work/ProjectA
```

The wizard needs a terminal. It asks plain questions in five steps and **writes nothing until you confirm**. It shows every change next to the current value.

**On a new machine it first offers the three model tiers.** If there are no model groups yet, it asks "Set up default model groups now?". It looks for the `claude` and `cursor-agent` commands and suggests a group for each tier: `claude-haiku-5-5` for `small`, `claude-sonnet-5-5` for `medium` and `claude-opus-5-5` for `large`, on whichever of the two it found. You can edit each line or type `none` to skip it. A small model assesses every task, and the workflow picks the tier for each session from that, so you never choose a model per kind of work. It is asked once per machine. The installer can set the same groups: `sdlc-orchestrator install --target claude --small claude:claude-haiku-5-5 --medium claude:claude-sonnet-5-5 --large claude:claude-opus-5-5`.

| Step | What it asks | A safe answer if unsure |
|---|---|---|
| 1. AI and model | Shows the default platform and says that sessions run on the tier group the assessment picks. Nothing is asked per kind of work | Nothing to answer. Define the tiers once, so a CLI default is never used |
| 2. Tests | The command that runs your tests | Accept the one it detected. Set it by hand if the repo has more than one project |
| 3. Coding checks | Tests first, files outside the plan, worktrees, static analysis | Accept the defaults |
| 4. Pull requests | CI gate, PR feedback, database structure | Leave them off for now. Turn them on later with `features set` |
| 5. Review and install | Shows every change, then offers to install the agent for your chat tool | Confirm, and say yes to the install |

The install adds the **sdlc-orchestrator** agent and the two MCP servers to your chat tool. Unless you pass `--no-integrations`, it also registers the Atlassian (Jira) and GitHub MCP servers in that tool; existing entries are kept. Add `--dry-run` to see every file and command first without changing anything. Later you can install again or for another tool: `sdlc-orchestrator install --target copilot-cli|claude|cursor`.

### 4. Open a new chat and say hi

Start a **new** chat (an old one does not see the new agent). Select the **sdlc-orchestrator** agent (Cursor: `@sdlc-orchestrator`) and say `hi`.

It works if the agent greets you and offers numbered options. If it says a tool is missing, see [If something goes wrong](#if-something-goes-wrong).

The wizard only covers the common settings. The next section shows how to check and change everything else.

## Configure a repo

Settings live in one file, `~/.ai-sdlc-orchestrator/config.json` (set `SDLC_DATA_DIR` to move it). Top-level keys are global. A repo's own settings sit under `projects` with the repo path as the key, and **a repo value beats a global one**. A change takes effect on the next dispatch. Only you change settings, through the CLI or the file. The chat agent can read them but is not meant to change them.

### Three ways to change a setting

| Way | Use it for |
|---|---|
| `sdlc-orchestrator setup --repo <path>` | The first time, or to walk through the main settings again. Shows every change and writes only after you confirm |
| `sdlc-orchestrator config set <key> <value> --repo <path>` | One change. Leave out `--repo` to set it for every repo. `config unset <key>` removes it |
| Edit `config.json` | Many changes at once, or a nested setting. A bad value is refused the next time it is read |

Use forward slashes in repo paths, also on Windows (`D:/work/ProjectA`).

### What a repo needs

Only three things. Everything else is optional.

| Need | Why | Set it with |
|---|---|---|
| The repo is registered | The agent only works on repos it knows | `sdlc-orchestrator repos add D:/work/ProjectA` (the wizard does this) |
| Model groups `small`, `medium`, `large` | A worker session with no model is **refused** (`require_model` is on by default), so nothing runs on a CLI's costlier default | The wizard, `groups add small claude:<model>` (and `medium`, `large`), or `install --small ... --medium ... --large ...` |
| A test command | The Test stage runs it. It is detected from `package.json`, `pom.xml`, `pyproject.toml` and similar. Set it by hand when the repo has more than one project | `config set test_command "npm test" --repo D:/work/ProjectA` |

### Common settings

| You want | Command (add `--repo D:/work/ProjectA` for one repo) |
|---|---|
| A different default AI | `config set default_platform copilot` (`claude`, `copilot`, `cursor`, `codex` or a custom id) |
| A model for a platform | `config set platforms.claude.model <model>` |
| Stronger or cheaper models per tier | `groups add large claude:<strong-model>`, `groups add small claude:<cheap-model>`. The assessment picks the tier for each session |
| A different reviewer than the coder | Name a platform or model on the review call; the review says whether it was really independent ([docs/configuration.md](docs/configuration.md)) |
| Failing tests written first for features and bugs | `config set tests_first true` |
| Stricter scope: fail when a session touches files outside the plan | `config set scope_check fail` (`off`, `warn` is the default) and `config set scope_allow "package-lock.json,docs/**"` |
| Branch names | `branch set "feature/{key}"` (the default is `story/{key}`) |
| Tickets are GitHub issues, not Jira | `tickets set github` |
| Run several stories in parallel | `config set worktree true` and `config set worktree_setup "npm ci"`. Each task gets its own full copy of the repo |
| Cap sessions per platform | `config set platforms.claude.max_concurrent 2` |
| The CI gate, PR feedback, test levels, database structure | `features set ci_gate=on pr_feedback=on --repo D:/work/ProjectA`. All are off by default. `ci detect --repo D:/work/ProjectA` reads the required checks from GitHub |
| Browser verification or end-to-end tests | `config set verify_url https://app.example.test`, or `config set e2e_command "pnpm e2e"` with `e2e_paths` |
| A check of your own before a step | `hooks add lint-first --event pre_transition --stage test --command "npm run lint"` |

A tier with no group uses the nearest defined one, the stronger first. With no group at all, a session uses `default_platform` and the repo's `model`. A platform or model named on a single call wins over the tier.

### Check what is in effect

```
sdlc-orchestrator config show --repo D:/work/ProjectA     everything set for the repo
sdlc-orchestrator model show --repo D:/work/ProjectA      the repo model and the small, medium and large groups
sdlc-orchestrator features show --repo D:/work/ProjectA   options that are on, and any that are NOT READY
```

Run `model show` after the wizard. It is the quickest way to catch a missing model before the first dispatch.

### An example `config.json`

This is the shape the wizard writes on a first run. The three **model groups** `small`, `medium` and `large` are the tiers. Each is a list of `platform` and `model` pairs: the first member runs, and the next one takes over when the first hits a usage limit. A small model assesses every task, and the workflow picks the tier for each session from that assessment, so no kind of work is tied to a model. The repo entries only hold what differs from the global settings.

```json
{
  "default_platform": "claude",
  "model_groups": {
    "small":  [ { "platform": "cursor", "model": "claude-haiku-5-5" },  { "platform": "claude", "model": "claude-haiku-5-5" } ],
    "medium": [ { "platform": "claude", "model": "claude-sonnet-5-5" }, { "platform": "cursor", "model": "composer-2.5" } ],
    "large":  [ { "platform": "claude", "model": "claude-opus-5-5" } ]
  },
  "branch_pattern": "story/{key}",
  "projects": {
    "D:/work/ProjectA": {
      "test_command": "npm test",
      "worktree": true,
      "tests_first": true,
      "scope_check": "fail",
      "features": { "ci_gate": true, "pr_feedback": true }
    },
    "D:/work/ProjectB": {
      "test_command": "dotnet test App.sln",
      "ticket_source": "github"
    }
  }
}
```

Model names are placeholders. Use names your AI CLI accepts. Here `ProjectA` runs stories in parallel with a CI gate and PR feedback. `ProjectB` reads tickets from GitHub issues. To build the same groups from the CLI: `groups add medium claude:claude-sonnet-5-5 cursor:composer-2.5`.

### More than one repo

Register each with `repos add` and give each its own entry under `projects`. A repo with no value for a setting uses the global one. If the folder you register is not a git repo but holds several, list them: `"child_repos": ["api", "web"]`. The agent then splits the work into one task per child repo, each with its own branch and PR.

After you change the agent files or pull an update, run `npm run build` and `sdlc-orchestrator install --target <tool>`, then open a new chat. Every setting and what it means: [docs/configuration.md](docs/configuration.md). Every command: [docs/cli.md](docs/cli.md).

## Your first story

Pick a small, real change in the repo you registered. A one-file change is a good first run. It exercises the whole loop at low cost.

**1. Describe it.**

```
Work on D:/work/ProjectA: add retry with backoff to the email sender
```

A Jira key works too (`start jira PROJ-123`). Name the repo, the file if you know it, and what "done" looks like.

**2. Assessment and triage.** A small model first rates difficulty and risk, and may propose a clearer version of your request, which you approve or edit. The agent then rates the story and a short read-only session measures the repo. It tells you which path the story takes:

- **Light** (small, reversible, clear): straight to implementation.
- **Heavy** (breaking, irreversible, vague, or many files): requirement, design and plan first.
- **Big** (many parts or repos): it shows a numbered list of parts and creates nothing until you agree.

**3. Requirement, design, plan (heavy path).** Each is a separate read-only session, about 1 to 5 minutes. The agent shows a short summary and the document is saved as a Markdown file. You are asked three kinds of things:

- **Answer open questions** in the requirement. It cannot move on while a question is open or a criterion is not testable.
- **Confirm or revise** the document. Say what to change, or edit the file yourself in any editor. A revision makes a new version, and the next stage reads your edits.
- **Approve the plan** if it is risky. Coding is refused until you do. If you revise the plan afterwards, you approve again.

**4. Implementation.** A coding session works on its own branch (`story/<key>`, never `main`). The plan's file list is its allowed scope. The server checks the result and the agent reports what changed, including files outside the plan.

**5. Test.** The server runs your test command. On failure the output goes back to the coder, up to 3 times by default. Then the task is flagged `needs_attention` and waits for you.

**6. Review.** The agent offers an independent AI review of the branch: lint, typecheck and a security pass first, then a reviewer judges the diff against the requirement. If it asks for changes, they go back to implementation (up to 2 times by default). With the options on, it also reads CI checks and PR comments and asks you what to fix.

**7. Done.** Look at the branch, open the PR and **merge it yourself**. The orchestrator never merges or pushes.

While a session runs, the agent tells you how long it has been running and what it last printed. It never cancels on its own. If a session looks stuck, it offers to keep waiting, cancel and retry, or retry on another platform.

### Words you can use at any time

```
what's open?           list unfinished stories, numbered
continue 2             resume story 2 from the list
resume PROJ-123        resume by Jira key, PR number or task id
show the plan          show a stage document
approve the plan       record your approval of a risky plan
fix this bug: ...      a failing test is written and frozen first
small tweak: rename X to Y in file.ts     one coding session, no documents regenerated
skip design            for familiar work, go straight to coding
remove 2               drop a story
what did this task cost?
```

Be specific. Naming the file, line or value saves the worker from searching. Start a **new chat for each task**: a long chat carries every earlier document in every turn. More tips: [docs/working-with-the-agent.md](docs/working-with-the-agent.md).

## Look around

| You want to see | Run |
|---|---|
| Inbox, tasks, documents, cost, approvals in a browser | `sdlc-orchestrator ui` |
| One story from a terminal | `sdlc-orchestrator tasks show <task>` |
| The stage documents | `~/.ai-sdlc-orchestrator/artifacts/<task>/<stage>.v<N>.md` |
| Where time goes | `sdlc-orchestrator tasks stats` |
| What is configured | `sdlc-orchestrator config show --repo D:/work/ProjectA` |

Away from the keyboard: `sdlc-orchestrator autopilot start --repo D:/work/ProjectA --hours 8` works the queue within your policy and parks anything that needs you ([docs/autonomous-mode.md](docs/autonomous-mode.md)). Try it after a few stories by hand, not before.

## What it costs

Every stage is a separate AI session, so cost scales with the number of stages, not only with the code. To keep it down:

- Say how big the change is. "Small tweak" skips the documents.
- Put cheap models in the `small` group and strong ones in `large`: the assessment sends only hard or risky tasks to `large`.
- Set `test_command` explicitly for repos with several projects, or the test step fails at once.
- Keep worktrees off unless you run stories in parallel: each one is a full copy of the repo.
- Ask `what did this task cost?`. Copilot reports no usage, so its numbers are lower bounds.

Details: [docs/cost-and-evals.md](docs/cost-and-evals.md).

## If something goes wrong

| Symptom | Likely fix |
|---|---|
| The agent is not in the list | Open a **new** chat. Run `sdlc-orchestrator install --target <tool>` again |
| The agent says a tool is missing | Both MCP servers (`workflow-state`, `dispatch`) must be started and their tools enabled in your chat tool |
| A dispatch is refused with a message about a model | No model group applies. Run `model show --repo <path>`, then define the tiers (`groups add small <platform>:<model>`), `config set model <name> --repo <path>` or `config set platforms.<id>.model <name>` |
| After `git pull` nothing changes | `npm run build`, then `sdlc-orchestrator install --target <tool>`, then a new chat |

Other symptoms (a worker that fails at once, the test step, `needs_attention`, Windows errors) are in [docs/troubleshooting.md](docs/troubleshooting.md).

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

## Supported AI providers

A provider is an AI CLI that runs as a worker, or as the chat host. Four are built in, and any other command can be added as a custom platform.

| Platform id | Chat host (`install --target`) | Worker sessions | Notes |
|---|---|---|---|
| `claude` (Claude Code) | `claude` | Yes | Dispatch and restriction rules run against the real CLI on Windows only; Linux and macOS are not verified ([docs/security.md](docs/security.md)) |
| `copilot` (GitHub Copilot CLI) | `copilot-cli` | Yes | Restriction rules and verify checked against the real CLI on Windows. Reports no token usage, so cost figures are lower bounds |
| `cursor` (Cursor agent) | `cursor` | Yes | Not verified against a real dispatch; its deny rules are not applied by this tool. Browser verification is refused on Cursor ([docs/configuration.md](docs/configuration.md)) |
| `codex` (OpenAI Codex CLI) | No | Yes | New and **not run against the real CLI**: built from OpenAI's published `codex exec` documentation and tested only against sample output. Read-only analysis uses `--sandbox read-only`; the git check afterwards still applies. Per-file deny rules and MCP servers are not passed to it. The `--model` flag is assumed, not confirmed in the documentation pages checked |
| Custom command | No | Yes | Declared under `platforms` in `config.json`; example in `config/config.example.json` |

No platform is preferred by the design. The chat host and each worker are chosen separately, and a model group (`small`, `medium` or `large`) can list members on several platforms: when one hits a usage or rate limit the next takes over, and `groups add <name> ... --rotate` spreads new dispatches across the members ([docs/configuration.md](docs/configuration.md#model-groups-the-small-medium-and-large-tiers)). The example config uses `claude` because the built-in default suggestions do, not because the tool needs it.

Each CLI must be installed and signed in on your machine. This project adds no AI service of its own: prompts and the files a worker reads go to that vendor under your account ([docs/security.md](docs/security.md#data-handling-and-secrets)). To add a built-in platform, see the `add-platform` recipe in [AGENTS.md](AGENTS.md).

## Project status

Version 0.1.0, tagged as a pre-release on GitHub. `private: true` in `package.json`, and no published package. Development is active and independent. Install it from a clone.

**Works today (covered by `npm test`, run on Linux and Windows in CI):** the workflow stages, gates, retry limits, scope check, review, the CLI and the dashboard, against fake worker CLIs.

**Tried against real CLIs:** Claude Code and Copilot CLI in limited manual runs, Cursor Agent only partly, all on Windows ([Development](#development), [docs/security.md](docs/security.md)). There is no evidence yet of use at team scale, so it is not claimed to be production-ready. Start on a repo where a wrong branch costs you nothing.

**Known limitations:**
- Not built: Confluence pull and push, creating Jira stories, release notes, deploy ([docs/lifecycle-workflow.md](docs/lifecycle-workflow.md)).
- Containers for worker CLIs are off by default and untried with the real CLIs ([docs/configuration.md](docs/configuration.md)).
- One user and one machine: state is a local SQLite file. Shared state, audit log and permissions are an open proposal (issue #16).
- Worker cost scales with the number of stages ([What it costs](#what-it-costs)).

**Planned or proposed work** is tracked in the [GitHub issues](https://github.com/khainx-developer/sdlc-orchestrator/issues). Open items there include real-world testing of PR feedback and the CI gate (#2), the Confluence and Jira write options (#8, #9, #11, #12), error-tracker bug intake (#17) and a code index (#13, which would reverse [ADR 0005](docs/decisions/0005-no-code-index.md)). Several are marked `blocked` or `needs-design`, so treat them as proposals, not promises.

## Contributing

Bug reports and feature requests go in [GitHub issues](https://github.com/khainx-developer/sdlc-orchestrator/issues) (templates are provided). Pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) has the steps, [AGENTS.md](AGENTS.md) has the layering and code rules, and `npm test` must pass. Report security problems as described in [SECURITY.md](SECURITY.md). A walkthrough you can record to show the tool: [docs/demo.md](docs/demo.md).

## License

[MIT](LICENSE).

## Documentation

| Read this | When |
|---|---|
| **Learn** | |
| [docs/workflow.md](docs/workflow.md) | A story step by step, the components, how to change the workflow |
| [docs/working-with-the-agent.md](docs/working-with-the-agent.md) | How to phrase requests, and how to keep the cost down |
| [docs/lifecycle-workflow.md](docs/lifecycle-workflow.md) | The full lifecycle (Jira, build, PR, CI, deploy, bugs): what is built and what is not |
| **Set up and use** | |
| [docs/cli.md](docs/cli.md) | Every command, the setup wizard, settings keys, what `install` writes, updating |
| [docs/configuration.md](docs/configuration.md) | Files, worktrees, branches, models, review, options, policy |
| [docs/dashboard.md](docs/dashboard.md) | The local dashboard: inbox, tasks, documents, cost, approvals |
| [docs/hooks.md](docs/hooks.md), [docs/autonomous-mode.md](docs/autonomous-mode.md) | Your own commands at workflow events; unattended runs |
| [docs/troubleshooting.md](docs/troubleshooting.md) | Symptoms and fixes |
| [docs/implementation-notes.md](docs/implementation-notes.md) | Why some code does what it does (the source has no comments) |
| **Safety and cost** | |
| [docs/security.md](docs/security.md) | Redaction, worker limits, browser verification |
| [docs/cost-and-evals.md](docs/cost-and-evals.md) | Token use, budgets, skill evals |
| **Knowledge and memory** | |
| [docs/knowledge-pipeline.md](docs/knowledge-pipeline.md), [docs/learnings.md](docs/learnings.md) | Project knowledge pages and team notes |
| **Reference** | |
| [docs/mcp-servers.md](docs/mcp-servers.md) | Every MCP tool |
| [docs/document-templates.md](docs/document-templates.md) | What each stage document contains |
| [docs/features.md](docs/features.md) | The feature list and a log of what shipped |
| **Design and contributing** | |
| [docs/architecture.md](docs/architecture.md) | How it fits together, and the decisions behind it |
| [docs/ai-factory-architecture.md](docs/ai-factory-architecture.md), [docs/ai-factory-migration-plan.md](docs/ai-factory-migration-plan.md) | The target split into a plugin, a general-purpose core and a runtime adapter, and the plan to get there |
| [docs/lifecycle-design.md](docs/lifecycle-design.md), [docs/dashboard-design.md](docs/dashboard-design.md), [docs/knowledge-base-design.md](docs/knowledge-base-design.md) | Design notes for the lifecycle, the dashboard and the knowledge base |
| [CONTRIBUTING.md](CONTRIBUTING.md), [AGENTS.md](AGENTS.md) | How to contribute; rules for AI assistants and contributors (open work is in the GitHub issues) |
| [SECURITY.md](SECURITY.md), [docs/demo.md](docs/demo.md) | How to report a vulnerability; a demo script |

State lives under `~/.ai-sdlc-orchestrator/` (override with `SDLC_DATA_DIR`): config, policy, the task database, stage documents, learnings and dispatch records.

## Development

`npm run build` compiles to `dist/`; `npm test` builds, runs every test and `evals check`. GitHub Actions (`.github/workflows/ci.yml`) runs `npm ci` and `npm test` on every pull request and push to `main`, on Linux and Windows; it never runs `evals run` and uses no secrets. The source is layered (interfaces, domains, stores and settings, shared; a module imports only from its own layer or below): [architecture.md](docs/architecture.md#code-layers). The product is also being split into a plugin, a general-purpose core and a runtime adapter: [docs/ai-factory-architecture.md](docs/ai-factory-architecture.md). Real-CLI evidence, all on Windows and from manual runs: Claude Code 2.1.337 and Copilot CLI 1.0.114 to 1.0.125 were exercised (restriction rules, verify, dispatch), and Cursor Agent was only checked for the verify limits; its deny rules and sandbox are unverified ([docs/security.md](docs/security.md)). For Claude Code 2.1.337, one read-only analysis dispatch, one coding dispatch and one read-only write attempt behaved as the adapter assumes (model selection, usage and output capture, the per-dispatch `--settings` file, read-only enforcement). The installed `sdlc-orchestrator` agent (`install --target claude`) was opened in a new chat and answers.
