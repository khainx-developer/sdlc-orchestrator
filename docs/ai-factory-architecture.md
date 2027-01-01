# AI Factory --- Architecture Vision and Technical Direction

**Status:** Architecture proposal, adopted as the target for this repository\
**Version:** 0.2\
**Purpose:** Define the direction, boundaries, core concepts, and
evolution path for a domain-agnostic AI agent execution platform.

**Companion document:** [archive/ai-factory-migration-plan.md](archive/ai-factory-migration-plan.md)
holds the step-by-step plan to reach this target from the current code.

### Changes in 0.2

-   Core's workflow is a guarded state machine, not a DAG engine (3.2, 6.2).
-   Core components are split into Phase 1 and Later (5.1.1).
-   New rules: the plugin prepares the workspace and verifies results
    (5.4); the orchestrator agent, MCP servers and CLI belong to the
    plugin (5.5).
-   Security rules from the existing product carry over (10.1).
-   First vertical slice is execution-only (19).
-   Open design questions answered or added (18).

------------------------------------------------------------------------

## 1. Executive Summary

AI Factory is a **domain-agnostic platform for orchestrating AI agents,
managing tasks, and executing workflows through pluggable AI workers and
runtimes**.

The platform separates two concerns:

-   **AI Factory Core** provides shared capabilities for task
    management, workflow execution, worker allocation, model routing,
    runtime management, execution monitoring, artifacts, and
    platform-level policies.
-   **Plugins** define the domain-specific purpose, workflows, rules,
    inputs, outputs, and quality criteria. A plugin uses Core
    capabilities to execute its work without owning or reimplementing
    the underlying agent infrastructure.

The existing `sdlc-orchestrator` should evolve into an SDLC plugin. It
should retain software-development knowledge and workflows while
delegating generic execution capabilities to AI Factory Core.

The central architectural principle is:

> Plugins define what work should be done and how the domain workflow
> should operate. AI Factory Core determines how that work is scheduled
> and executed by available AI workers.

This creates a reusable platform that can support software development,
research, data analysis, business automation, and other domains without
embedding those domains into Core.

------------------------------------------------------------------------

## 2. Product Vision

Build a platform that turns AI agents and coding/reasoning CLIs into
managed execution resources.

Rather than treating an AI CLI as an isolated assistant, AI Factory
treats it as a worker that can be selected, assigned work, monitored,
stopped, retried, and evaluated through a consistent platform interface.

The platform should support:

-   Multiple AI providers and agent CLIs.
-   Multiple models and model configurations.
-   Multiple execution environments: local processes, containers, and
    remote workers.
-   Multiple plugins with independent domain workflows.
-   Concurrent tasks and worker instances.
-   Long-running workflows with state, artifacts, approvals, and
    recovery.
-   Observable execution with cost, duration, status, and quality
    information.

### 2.1 What AI Factory is

AI Factory is:

-   A task and execution management platform.
-   A generic workflow execution foundation.
-   A multi-agent dispatch and scheduling system.
-   A provider- and runtime-independent agent platform.
-   A plugin host for domain-specific AI applications.

### 2.2 What AI Factory is not

AI Factory Core is not:

-   A software-development workflow engine.
-   A replacement for Claude Code, GitHub Copilot CLI, Cursor CLI, or
    other agents.
-   A single autonomous agent that performs every task itself.
-   A repository-specific code intelligence system.
-   A place to hardcode domain-specific concepts such as requirements,
    pull requests, research reports, or data pipelines.

Those capabilities may exist in plugins or external integrations.

------------------------------------------------------------------------

## 3. Architectural Principles

### 3.1 Domain agnostic

Core must not depend on a particular business domain.

Core understands generic concepts such as:

-   Task
-   Workflow
-   Workflow step
-   Execution
-   Worker
-   Capability
-   Runtime
-   Artifact
-   Approval
-   Policy
-   Event

Core must not need to understand what `CodeReview`,
`RequirementAnalysis`, `ResearchSynthesis`, or `DataCleaning` means.

### 3.2 Workflow agnostic

Core provides generic workflow primitives, not predefined domain
workflows.

It may support:

-   Sequential steps.
-   Dependencies and DAG execution.
-   Conditional transitions.
-   Parallel branches.
-   Approval gates.
-   Retry policies.
-   Timeouts and cancellation.
-   Workflow state persistence.

Plugins define the meaning and configuration of those steps.

**Decision (0.2):** Core's first workflow model is a guarded state
machine. A stage is a string. A transition is validated against a policy
that is data. A gate is a check that a plugin registers. The caller (a
person, a chat agent or a plugin loop) chooses the next step, and Core
refuses an illegal one and records why. This matches how the SDLC
orchestrator works today. DAG execution, parallel branches and
engine-driven scheduling are a later phase, added only when a plugin
needs them.

### 3.3 Provider independent

Core must not couple task definitions or plugin logic to a specific AI
provider or CLI.

A plugin should request capabilities and constraints. Core should select
an eligible worker and provider based on routing policy, availability,
cost, and other execution requirements.

### 3.4 Runtime independent

An agent should be executable through different runtime environments
without changing the provider adapter or plugin.

Examples:

-   Local process runtime.
-   Docker/container runtime.
-   Remote worker runtime.

Provider integration and execution location are separate dimensions.

### 3.5 Plugin extensibility

A plugin should be able to define its own:

-   Domain task types.
-   Workflow definitions.
-   Step instructions and inputs.
-   Domain-specific validation.
-   Artifact formats and interpretation.
-   External integrations.
-   Human approval requirements.

Plugins should use Core through stable contracts and services, not by
directly accessing Core's database or process internals.

### 3.6 Deterministic control around probabilistic agents

Use ordinary software for rules that can be enforced deterministically.

-   Core validates permissions, state transitions, budgets, concurrency,
    and execution policies.
-   Workers perform AI-driven reasoning and execution.
-   Plugins validate domain-specific acceptance criteria.
-   Tests and external tools provide objective evidence where possible.

A prompt instruction is not a security boundary or a substitute for
server-side validation.

------------------------------------------------------------------------

## 4. High-Level Architecture

``` text
+--------------------------------------------------------------+
|                    Applications / Plugins                    |
|                                                              |
|  +------------------+  +----------------+  +---------------+ |
|  | SDLC Plugin      |  | Research Plugin|  | Future Plugin | |
|  |                  |  |                |  |               | |
|  | Domain workflows |  | Domain workflow|  | Domain logic  | |
|  | Domain policies  |  | Domain rules   |  | Domain rules  | |
|  | Integrations     |  | Integrations   |  | Integrations  | |
|  +------------------+  +----------------+  +---------------+ |
+-------------------------------+------------------------------+
                                |
                    Plugin SDK / Core API / Events
                                |
+-------------------------------v------------------------------+
|                       AI FACTORY CORE                         |
|                                                              |
|  +----------------+  +------------------+  +----------------+ |
|  | Task Management|  | Workflow Runtime |  | Plugin Registry| |
|  +----------------+  +------------------+  +----------------+ |
|                                                              |
|  +----------------+  +------------------+  +----------------+ |
|  | Worker Manager |  | Model Router     |  | Scheduler      | |
|  +----------------+  +------------------+  +----------------+ |
|                                                              |
|  +----------------+  +------------------+  +----------------+ |
|  | Dispatch       |  | Policy / Security|  | Artifact Store | |
|  +----------------+  +------------------+  +----------------+ |
|                                                              |
|  +----------------+  +------------------+  +----------------+ |
|  | Event System   |  | Observability    |  | Persistence    | |
|  +----------------+  +------------------+  +----------------+ |
+-------------------------------+------------------------------+
                                |
                         Runtime Interface
                                |
+-------------------------------v------------------------------+
|                      AGENT RUNTIME LAYER                      |
|                                                              |
|  +----------------+  +------------------+  +----------------+ |
|  | Local Runtime  |  | Container Runtime|  | Remote Runtime | |
|  +----------------+  +------------------+  +----------------+ |
|                                |                             |
|             Provider / CLI Adapters and Agent Processes      |
|                                                              |
|       Claude Code | GitHub Copilot CLI | Cursor CLI | ...    |
+--------------------------------------------------------------+
```

The diagram represents logical boundaries. These components do not need
to be separate services or repositories in the first implementation.
Start with a modular architecture and split deployment units only when
there is a concrete operational need.

------------------------------------------------------------------------

## 5. Responsibility Boundaries

### 5.1 AI Factory Core

Core owns shared platform capabilities.

  -----------------------------------------------------------------------
  Component                           Responsibility
  ----------------------------------- -----------------------------------
  Task Management                     Create and track generic tasks,
                                      priorities, status, metadata, and
                                      relationships.

  Workflow Runtime                    Execute generic workflow
                                      definitions, steps, dependencies,
                                      transitions, and approval gates.

  Plugin Registry                     Discover, register, configure,
                                      enable, and disable plugins.

  Worker Management                   Maintain worker profiles,
                                      capabilities, availability, limits,
                                      and health.

  Model Router                        Select a provider/model/worker
                                      candidate according to requirements
                                      and policy.

  Scheduler                           Queue work, allocate capacity,
                                      manage concurrency, and dispatch
                                      eligible executions.

  Dispatch Engine                     Create and control execution
                                      requests through the runtime
                                      abstraction.

  Runtime Management                  Start, stop, cancel, monitor, and
                                      recover agent processes or
                                      containers.

  Policy and Security                 Enforce authorization, execution
                                      permissions, resource limits, and
                                      platform constraints.

  Artifact Management                 Store and reference execution
                                      inputs, outputs, logs, and
                                      generated artifacts.

  Event System                        Publish lifecycle events and
                                      support plugin reactions.

  Observability                       Record execution status, duration,
                                      usage, costs, failures, and
                                      operational metrics.

  Persistence                         Store platform state and execution
                                      metadata.
  -----------------------------------------------------------------------

Core should expose stable services and APIs to plugins. It should not
expose internal database tables or require plugins to know which CLI
command is used.

#### 5.1.1 What is in Core first

The table above is the long-term scope. Not every component is built
first. Build what the SDLC plugin needs now and add the rest when a
second plugin shows what is really shared.

| Component | Phase |
|---|---|
| Dispatch Engine and Runtime Management (local runtime) | 1 |
| Provider adapters and Worker Management (profiles, capabilities, limits) | 1 |
| Model Router (platform, model and group choice, rotation on limits) | 1 |
| Observability: usage, cost, duration, per-request cost limit | 1 |
| Event System (in-process) | 1 |
| Policy and Security: restrictions, redaction, timeouts | 1 |
| Persistence: execution records, retention, lost-process recovery | 1 |
| Artifact Management (references and hashes only) | 2 |
| Scheduler (queue, concurrency across workers) | 2 |
| Container runtime | 2 |
| Task Management and guarded state machine | 3, when a second plugin needs it |
| Plugin Registry | 3 |
| Remote runtime, DAG workflows | Later |

Until Phase 3, tasks, stages, gates and approvals stay in the SDLC
plugin. Core does not store them.

### 5.2 Plugin

A plugin owns domain-specific behavior.

A plugin may define:

-   Domain-specific task types and metadata schemas.
-   Workflow templates and step definitions.
-   Prompts, instructions, and skills used by its workflows.
-   Required capabilities for each step.
-   Domain-specific constraints and policies.
-   Input and output artifact schemas.
-   Acceptance criteria and validation logic.
-   External system integrations.
-   Human review and approval requirements.

For example, the SDLC plugin may define requirement analysis, technical
design, implementation, code review, test validation, and pull-request
preparation.

Core sees these as plugin-defined workflow steps with generic execution
requirements. It does not need to understand their software-engineering
meaning.

### 5.3 Agent Runtime and Provider Adapters

Keep the runtime and provider concepts separate.

**Provider/agent adapter responsibilities:**

-   Build the command and arguments for a particular CLI.
-   Transport prompts and structured inputs.
-   Interpret provider-specific output and exit status.
-   Parse provider-specific usage information when available.
-   Describe supported capabilities and limitations.

**Runtime responsibilities:**

-   Launch and supervise a process or container. Worker AI processes
    start only here (`ai-runtime-adapter/runtime/`). Core itself imports
    no `node:child_process`; a plugin may run short helper commands
    such as git, but never starts a worker.
-   Provide the working directory and mounted resources.
-   Manage environment variables and credentials securely.
-   Stream output and lifecycle events.
-   Enforce timeout, cancellation, and resource limits.
-   Collect exit status and execution metadata.

A Claude Code adapter should be able to run through either a local or
container runtime. Docker-specific behavior should not be embedded in
the Claude adapter.

### 5.4 Workspace and verification rule

Core does not know about git, branches, repositories or any other
domain resource.

-   The plugin prepares the workspace (for example a branch or a
    worktree) before it submits an execution, and passes the folder to
    Core.
-   Core runs the worker with the requested permission (`read-only` or
    `read-write`) and reports which protection the adapter actually
    applied (`enforcement`).
-   When Core reports `completed`, the plugin verifies the result with
    its own checks (for example: nothing changed in a read-only run,
    only planned files changed, protected tests untouched) and records
    its own verdict.

Core's status says how the process ended. The plugin's verdict says
whether the work is acceptable. A plugin may combine the two into one
status for its own users, but Core never does.

### 5.5 What belongs to the plugin, not to Core

For the SDLC plugin this includes:

-   The orchestrator agent: system prompt, playbooks and stage skills.
-   The MCP servers and CLI that expose the product to a person or a
    chat agent. They call Core through its client interface.
-   Autopilot (unattended runs) and evals.
-   Prompt building: skills, learnings, repository instruction files.
-   Knowledge pages, learnings and precedent search.
-   Hooks that run around stages. Core emits events; hooks are one
    subscriber that the plugin owns.

Core's API is a TypeScript interface called in-process. It may later be
served over a local transport without changing the plugin.

------------------------------------------------------------------------

## 6. Core Domain Model

The domain model should distinguish the work to be completed from each
attempt to execute it.

### 6.1 Task

A Task represents a unit of work requested by a plugin or user.

Typical fields:

-   `id`
-   `pluginId`
-   `type`
-   `title`
-   `description`
-   `inputReferences`
-   `priority`
-   `status`
-   `requirements`
-   `constraints`
-   `createdAt`
-   `updatedAt`

The `type` and domain-specific metadata may be defined by a plugin. Core
stores and manages them without interpreting their business meaning.

### 6.2 Workflow

A Workflow represents a reusable or instantiated sequence/graph of work.

Typical concepts:

-   Workflow definition and version.
-   Workflow instance.
-   Steps and dependencies.
-   Conditional transitions.
-   Parallel branches.
-   Approval requirements.
-   Retry and timeout policies.
-   Current state and execution history.

Core provides the generic workflow runtime. Plugins supply workflow
definitions and domain-specific step behavior.

In 0.2 the runtime is a guarded state machine (see 3.2). The concepts
below that need an engine (parallel branches, dependency graphs) are
targets for a later phase, not for the first implementation.

### 6.3 Execution

An Execution represents one attempt to perform a task or workflow step.

A task may have multiple executions over time.

For example:

1.  Claude Code performs an implementation attempt.
2.  Copilot CLI performs an independent review.
3.  Claude Code addresses review findings.
4.  A validation execution runs tests.

Each execution should have its own:

-   Execution ID.
-   Parent task and workflow-step references.
-   Selected worker and runtime.
-   Provider/model details where available.
-   Input artifact references.
-   Start and end timestamps.
-   Status and exit information.
-   Logs and usage metrics.
-   Output artifact references.
-   Failure and retry information.

This separation supports retries, model comparisons, independent review,
and recovery without losing task history.

### 6.4 Worker Profile and Worker Instance

These should be separate concepts.

**Worker Profile** describes an available kind of agent:

-   Provider and CLI adapter.
-   Model configuration.
-   Capabilities.
-   Supported input/output modes.
-   Supported runtime types.
-   Default limits and policies.

**Worker Instance** represents a concrete running or allocated execution
resource:

-   Instance ID.
-   Worker profile ID.
-   Runtime instance/process/container ID.
-   Current status.
-   Assigned execution.
-   Resource usage.
-   Health and heartbeat information.

One worker profile can have multiple instances, subject to concurrency
and resource limits.

### 6.5 Capability

A Capability describes what a worker can do, independently of its
provider name.

Examples:

-   `code-analysis`
-   `dotnet`
-   `typescript`
-   `implementation`
-   `code-review`
-   `research`
-   `document-generation`
-   `data-analysis`

Capabilities may include metadata such as supported languages, tools,
context limits, or execution requirements.

Capabilities are matching signals, not proof of quality. Core should
combine them with routing policies and observed performance.

### 6.6 Artifact

An Artifact is a stored or externally referenced input or output.

Examples:

-   Requirement document.
-   Implementation plan.
-   Source-code diff.
-   Test report.
-   Research report.
-   Dataset summary.
-   Execution log.

Core manages artifact identity, storage references, metadata, versions,
and access control. Plugins define the domain meaning and validation of
their artifacts.

### 6.7 Event

Events communicate lifecycle changes without tightly coupling
components.

Examples:

-   `task.created`
-   `task.updated`
-   `workflow.started`
-   `workflow.step.ready`
-   `execution.queued`
-   `execution.started`
-   `execution.output`
-   `execution.completed`
-   `execution.failed`
-   `approval.requested`
-   `approval.completed`
-   `artifact.created`

Events should have versioned schemas and correlation identifiers.

------------------------------------------------------------------------

## 7. Plugin Contract and SDK

The Plugin SDK is the supported boundary between plugins and Core.

A plugin should be able to:

1.  Register itself and its metadata.
2.  Register task types and schemas.
3.  Register workflow definitions.
4.  Declare required capabilities and execution constraints.
5.  Submit tasks and workflow instances.
6.  Subscribe to relevant lifecycle events.
7.  Provide domain-specific validation.
8.  Request human approval through Core services.
9.  Read and write artifacts through the artifact service.
10. Integrate external domain systems.

Illustrative TypeScript contract:

``` typescript
interface IFactoryPlugin {
  id: string;
  version: string;

  register(context: IFactoryPluginContext): Promise<void>;

  onTaskCreated?(task: FactoryTask): Promise<void>;

  onExecutionCompleted?(
    execution: FactoryExecution
  ): Promise<void>;
}

interface IFactoryPluginContext {
  tasks: ITaskService;
  workflows: IWorkflowService;
  executions: IExecutionService;
  workers: IWorkerQueryService;
  artifacts: IArtifactService;
  approvals: IApprovalService;
  events: IEventBus;
}
```

This is an architectural sketch, not a finalized API. The actual SDK
should define error handling, async behavior, schema validation,
compatibility, permissions, and lifecycle guarantees.

### 7.1 Plugin isolation

Plugins should not:

-   Access Core's database directly.
-   Launch provider CLIs directly.
-   Bypass scheduler or execution policies.
-   Read secrets they do not need.
-   Modify another plugin's task or artifacts without authorization.

Plugins should use Core services and explicit permissions.

### 7.2 Plugin packaging

Begin with in-process or locally loaded plugins if that is sufficient
for the initial product. Design the contract so that plugins can later
run out of process if isolation, independent deployment, or third-party
extensibility requires it.

Do not introduce a distributed plugin architecture before there is a
real need.

------------------------------------------------------------------------

## 8. Worker Selection and Model Routing

Plugins should express execution requirements, not choose a CLI
directly.

Example plugin request:

``` yaml
task:
  type: implementation
  requirements:
    capabilities:
      - code-analysis
      - dotnet
      - implementation

  constraints:
    isolated_workspace: true
    max_cost: 2.00
    timeout_seconds: 1800
```

Example worker profile:

``` yaml
worker:
  id: claude-code
  provider: anthropic
  adapter: claude-cli

  capabilities:
    - code-analysis
    - dotnet
    - implementation
    - code-review

  runtimes:
    - local
    - docker

  limits:
    max_concurrent: 2
```

Core evaluates eligible workers using:

1.  Required capability matching.
2.  Plugin and platform policy.
3.  Provider and runtime availability.
4.  Cost and execution budget.
5.  Concurrency and resource capacity.
6.  Historical quality and reliability data.
7.  Explicit user or plugin preferences.

### 8.1 Routing should be measurable

Do not assume one provider is always best for a task category.

Collect evidence such as:

-   Success rate by task category.
-   Test pass rate.
-   Review acceptance rate.
-   Retry frequency.
-   Human intervention rate.
-   Execution duration.
-   Cost per successfully completed task.

Use these metrics to improve routing over time.

### 8.2 Fallback

Fallback should be policy-driven.

If a provider is unavailable, Core may select another eligible worker.
However, it should not silently change a task's security, budget, or
quality requirements.

Record the routing decision and the reason for it.

------------------------------------------------------------------------

## 9. Scheduling and Execution Lifecycle

A typical execution lifecycle:

``` text
Requested
   |
   v
Validated
   |
   v
Queued
   |
   v
Worker Selected
   |
   v
Runtime Allocated
   |
   v
Running
   |
   +------> Awaiting Input / Approval
   |
   v
Collecting Results
   |
   v
Completed / Failed / Cancelled / Timed Out
```

Core should own the lifecycle and persist state transitions.

### 9.1 Scheduler responsibilities

-   Queue executions by priority and readiness.
-   Respect workflow dependencies.
-   Enforce worker concurrency.
-   Allocate runtime capacity.
-   Apply retry and timeout policies.
-   Avoid duplicate dispatch where possible.
-   Support cancellation and graceful shutdown.
-   Recover or mark executions whose runtime disappears.

Status: concurrency limits per worker and a first-in-first-out queue exist (issue #56): in memory, one limit per platform, queue timeout and cancel while queued. Priorities, dependencies and a durable queue are not built.

### 9.2 Idempotency and recovery

Long-running AI executions can be interrupted by process crashes, host
restarts, network failures, or provider issues.

Design for:

-   Durable execution records.
-   Idempotency keys for dispatch requests.
-   Explicit execution state transitions.
-   Heartbeats or runtime health checks where applicable.
-   Reconciliation between persisted state and actual processes.
-   Safe retry behavior.
-   Clear handling of uncertain outcomes.

Do not assume that a process launch or API request happens exactly once.
Prefer at-least-once delivery with idempotent handling where practical.

------------------------------------------------------------------------

## 10. Security and Isolation

AI workers may execute commands, modify files, access repositories, and
use external tools. Treat them as untrusted execution processes.

Core should enforce platform-level security controls:

-   Least-privilege credentials.
-   Explicit filesystem and workspace access.
-   Secret isolation and redaction.
-   Runtime-level process isolation.
-   CPU, memory, disk, and time limits.
-   Network restrictions where appropriate.
-   Controlled tool permissions.
-   Audit records for sensitive operations.
-   Approval gates for high-impact actions.

Provider-specific permission flags are useful but should not be treated
as the only security boundary.

For isolated or untrusted workloads, use container or remote execution
environments with appropriately restricted mounts, credentials, and
network access.

### 10.1 Rules carried over from the existing product

These already hold in `sdlc-orchestrator` and stay true in Core:

-   **Rules live in code, not prompts.** Limits, permissions and state
    checks are enforced by Core. A prompt is never the control.
-   **Untrusted content.** Prompts, worker output and plugin metadata
    are data. Secret redaction runs on every path that stores or returns
    external text.
-   **No automatic writes of durable knowledge.** Core never turns
    worker output into stored instructions or memory.
-   **Nothing is written into a user's repository** by Core. Only a
    plugin's own workspace preparation and a worker running with
    `read-write` permission can change files, and never on a protected
    branch.
-   **Hooks can refuse, never approve.** A hook or subscriber may stop a
    step, but cannot approve or skip one.
-   **Cross-platform.** Core runs on Windows, macOS and Linux. It uses
    portable path and process handling and no shell-only commands.
-   **Workers start only in the runtime.** Worker AI processes start
    only in `ai-runtime-adapter/runtime/`. Core imports no
    `node:child_process`. Plugin helpers (git, checks, CI detection) and
    CLI setup commands may use it, from a list pinned in a test.
-   **No new runtime dependencies** unless explicitly decided.

------------------------------------------------------------------------

## 11. Artifacts, Context, and Knowledge

Core should manage artifact references and execution context without
becoming a domain-specific knowledge system.

A plugin determines what information is relevant to a workflow step. It
may prepare context from its own integrations, repositories, indexes, or
domain knowledge.

Core can provide generic support for:

-   Artifact storage and retrieval.
-   Versioning and content hashes.
-   Input/output references.
-   Execution context manifests.
-   Size limits and retention policies.
-   Access control.
-   Provenance linking outputs to their inputs and executions.

Avoid putting all domain data into every worker prompt. Plugins should
construct focused context, and Core should enforce payload and resource
limits.

A future codebase intelligence service may be useful to the SDLC plugin,
but it should not become a mandatory dependency of AI Factory Core.

------------------------------------------------------------------------

## 12. Observability and Evaluation

AI Factory must make execution behavior visible and measurable.

### 12.1 Operational metrics

-   Queue wait time.
-   Execution duration.
-   Worker utilization.
-   Worker availability.
-   Timeout and failure rates.
-   Retry rate.
-   Resource consumption.
-   Provider availability.

### 12.2 AI usage and cost metrics

-   Input/output tokens when available.
-   Provider-reported usage.
-   Estimated or reported cost.
-   Cost per task.
-   Cost per successful task.
-   Cost by plugin, task type, provider, and model.

Usage and cost data may differ by provider. Preserve source and
confidence information rather than pretending every provider reports
identical metrics.

### 12.3 Quality metrics

-   Acceptance-criteria completion.
-   Test pass rate.
-   Review findings.
-   Rework rate.
-   Human intervention.
-   Successful completion rate.

Core collects generic measurements and execution evidence. Plugins
define domain-specific quality evaluation.

------------------------------------------------------------------------

## 13. Storage and Deployment Strategy

Start with a modular monolith and a simple deployment model.

A practical initial setup:

-   One Core service/process.
-   One durable database.
-   A local runtime for development.
-   A container runtime for isolated execution.
-   Provider CLI adapters.
-   A plugin SDK and one SDLC plugin.
-   A basic dashboard or operational interface.

SQLite can be appropriate for a local, single-instance deployment. Do
not migrate to a distributed database merely in anticipation of scale.
Introduce a server database when concurrent users, multiple Core
instances, shared state, or operational requirements justify it.

Keep these boundaries in code even if they initially run in one process.

------------------------------------------------------------------------

## 14. Repository and Package Direction

**Near-term structure (this repository).** The SDLC plugin, Core and the
runtime adapter are three folders in one repository, with an
import-boundary test that keeps Core free of plugin code:

``` text
src/
  plugins/sdlc/       layer 1: workflow, dispatch prompts and guards,
                      knowledge, autopilot, evals
  ai-factory-core/    layer 2: execution, usage, groups, events, client
  ai-runtime-adapter/ layer 3: platform adapters, runtime, process
                      helpers, restriction rules
  mcp/ cli/ ui/       interfaces (call the plugin, which calls Core)
  config/ shared/
```

Core may import only from the adapter layer, `shared/` and itself. The
adapter layer may import only `shared/` and itself. The plugin may
import Core through its public client interface only. Extraction into a
separate repository or package happens when the interface has been
stable across a second plugin.

A possible long-term repository structure:

``` text
ai-factory-core/
  packages/
    core-domain/
    task-management/
    workflow-runtime/
    worker-management/
    model-routing/
    scheduler/
    dispatch/
    artifact-management/
    observability/
    plugin-sdk/
    runtime-contracts/

  runtimes/
    local-runtime/
    docker-runtime/
    remote-runtime/

  adapters/
    claude-code/
    github-copilot/
    cursor-cli/

  apps/
    factory-api/
    factory-ui/

  tests/
    unit/
    integration/
    contract/
    end-to-end/
```

The SDLC plugin remains independent:

``` text
sdlc-orchestrator/
  src/
    workflows/
    task-types/
    domain-services/
    integrations/
    validators/
    plugin-entry.ts
  skills/
  docs/
  tests/
```

This is a logical target structure. It is not a requirement to create
every package or repository immediately. Keep the initial implementation
cohesive and extract modules when boundaries become stable.

------------------------------------------------------------------------

## 15. Migration Strategy from `sdlc-orchestrator`

Do not rewrite the existing project.

Use an incremental extraction approach.

### Step 1 --- Identify generic versus SDLC-specific responsibilities

Move or extract generic capabilities:

-   Task and execution lifecycle primitives.
-   Provider/CLI adapters.
-   Process execution.
-   Runtime management.
-   Worker capabilities.
-   Dispatch and scheduling primitives.
-   Generic artifact references.
-   Generic events and observability.

Keep in the SDLC plugin:

-   Requirement analysis.
-   Technical design.
-   Implementation planning.
-   Development workflow stages.
-   Code review workflow.
-   Software-specific acceptance criteria.
-   Jira and GitHub integrations.
-   Repository-specific context and policies.

### Step 2 --- Define Core contracts

Define and test:

-   Task contract.
-   Workflow contract.
-   Execution contract.
-   Worker profile and instance contracts.
-   Capability contract.
-   Runtime contract.
-   Artifact contract.
-   Plugin SDK.
-   Event schemas.

Keep the first version small. Avoid designing speculative abstractions
that have no concrete use case.

### Step 3 --- Extract runtime and provider adapters

Separate provider command construction from process/container lifecycle
management.

Ensure the same provider adapter can be executed through different
runtime implementations.

### Step 4 --- Make SDLC consume Core services

Replace direct process and dispatch ownership in the SDLC project with
calls to Core services.

Preserve existing SDLC workflows and behavior while changing the
execution boundary.

### Step 5 --- Validate with a second plugin

Build a small Research or Document Generation plugin.

The purpose is not to expand the product scope immediately. It is to
test whether Core is genuinely domain-agnostic.

If adding a second plugin requires changing Core to understand that
plugin's domain, revisit the boundary.

------------------------------------------------------------------------

## 16. Roadmap

### Phase 0 --- Boundary (added in 0.2)

**Goal:** Make the boundary visible and enforced before moving code.

-   Remove cyclic imports between the workflow, dispatch and knowledge
    modules.
-   Add Core folders (first `src/core/`, now `src/ai-factory-core/` and `src/ai-runtime-adapter/`) and an import-boundary test.
-   Move the files that already have no SDLC dependencies.

**Exit criteria:** The boundary test passes and all existing tests
still pass. See the migration plan for the steps.

### Phase 1 --- Core foundation

**Goal:** Establish the generic platform boundary.

-   Define core domain model.
-   Define task versus execution lifecycle.
-   Define worker profile and instance.
-   Define capability model.
-   Define runtime and provider adapter contracts.
-   Establish persistence and event conventions.

**Exit criteria:** A generic task can be submitted and represented
without SDLC-specific assumptions.

### Phase 2 --- Agent runtime

**Goal:** Execute multiple agent CLIs through a consistent interface.

-   Local process runtime.
-   Container runtime.
-   Provider adapters for Claude Code, GitHub Copilot CLI, and Cursor
    CLI.
-   Streaming output.
-   Cancellation and timeout.
-   Runtime status and result collection.
-   Integration tests for each supported adapter.

**Exit criteria:** The same execution contract works with multiple
providers and at least two runtime modes.

### Phase 3 --- Scheduler and worker management

**Goal:** Run multiple workers safely and predictably.

-   Worker registry.
-   Capability matching.
-   Queue and concurrency limits.
-   Execution allocation.
-   Retry and recovery.
-   Dependency-aware scheduling (only if a plugin needs it; the SDLC
    plugin chooses its own order today).
-   Resource limits.

**Exit criteria:** Multiple independent executions can run concurrently
with durable state and controlled resource usage.

### Phase 4 --- Plugin SDK and SDLC migration

**Goal:** Make domain workflows consumers of Core.

-   Plugin registration.
-   Workflow definitions.
-   Plugin task types.
-   Event subscriptions.
-   Artifact APIs.
-   Domain validation hooks.
-   Migrate SDLC execution to Core.

**Exit criteria:** SDLC workflows run without owning generic dispatch or
runtime infrastructure.

### Phase 5 --- Routing and observability

**Goal:** Optimize execution based on evidence.

-   Model and worker routing policies.
-   Provider fallback.
-   Usage and cost collection.
-   Execution dashboard.
-   Worker health and utilization.
-   Quality metrics.
-   Routing evaluation and benchmarking.

**Exit criteria:** Operators can explain why a worker was selected and
evaluate its cost and outcome.

### Phase 6 --- Broader plugin ecosystem

**Goal:** Validate and extend the platform across domains.

-   Add a second non-SDLC plugin.
-   Improve plugin versioning and compatibility.
-   Define plugin permissions.
-   Consider out-of-process plugins if required.
-   Consider remote worker nodes when operationally justified.

**Exit criteria:** New domain workflows can be added without
domain-specific changes to Core.

------------------------------------------------------------------------

## 17. Key Architectural Decisions

The following decisions should guide implementation.

  -----------------------------------------------------------------------
  Topic                               Direction
  ----------------------------------- -----------------------------------
  Product boundary                    Generic AI Factory Core plus domain
                                      plugins

  SDLC project                        Plugin, not the platform core

  Workflow ownership                  Guarded state machine in Core
                                      (later); domain definitions and
                                      gates in plugins. Tasks and
                                      stages stay in the SDLC plugin
                                      until a second plugin needs them

  Workspace and verification          Plugin prepares the workspace and
                                      verifies the result; Core runs the
                                      worker and reports enforcement

  Interfaces (agent, MCP, CLI)        Belong to the plugin

  Task and execution                  Separate entities

  Worker profile and instance         Separate entities

  Provider integration                Adapter per provider/CLI

  Execution location                  Runtime abstraction independent of
                                      provider

  Worker selection                    Capability- and policy-based
                                      routing

  Plugin access                       SDK/services/events, not direct
                                      database access

  Security                            Server-enforced policies and
                                      runtime isolation

  Initial architecture                Modular monolith

  Initial storage                     Simple durable database appropriate
                                      to deployment scale

  Scaling                             Introduce distributed components
                                      only when required

  Quality                             Core collects evidence; plugins
                                      define domain acceptance
  -----------------------------------------------------------------------

------------------------------------------------------------------------

## 18. Risks and Design Questions to Resolve

These questions should be answered incrementally, based on real use
cases:

1.  **Workflow ownership:** Should Core execute declarative workflow
    graphs only, or also support plugin-provided step handlers?
2.  **Plugin isolation:** Are plugins trusted and loaded in-process
    initially, or must third-party plugins be isolated from the
    beginning?
3.  **Worker identity:** How are worker profiles versioned when provider
    CLI versions, models, or capabilities change?
4.  **Execution recovery:** What state can be safely resumed, and what
    must be retried as a new execution?
5.  **Context handling:** Which context preparation belongs to plugins,
    and which payload limits and artifact mechanisms belong to Core?
6.  **Approval model:** Which approvals are platform-wide security
    controls, and which are domain-specific workflow decisions?
7.  **Cost enforcement:** How are provider-reported usage, estimates,
    and hard budget limits represented consistently?
8.  **Multi-tenancy:** Is the first target a single developer/team
    instance, or must tenant isolation be part of the initial data
    model?

Do not solve all of these up front. Prioritize decisions that affect the
first working vertical slice.

### 18.1 Answered in 0.2

-   **Workflow ownership (1):** Core executes a guarded state machine
    with policy data and plugin-registered gates. Plugins do not run
    step handlers inside Core. DAGs are later.
-   **Plugin isolation (2):** Plugins are trusted and loaded in-process.
    Revisit only for third-party plugins.
-   **Multi-tenancy (8):** Not in scope. One machine, one user or team,
    file and SQLite state. No tenant column in the first data model.

### 18.2 New questions

-   **Interactive sessions.** A verify session keeps talking to its
    worker through a handover. Is that a second request type (`lease`)
    that the plugin holds, or a long execution with input events?
    Decide after the one-shot execution works.
    Note (issue #52): the one-shot path now works, and verify is still
    the only interactive consumer. Not built. What verify uses today is
    small: a `prepare` step that runs before the worker starts and may
    pause the work clock, a `kill(reason)` handle, and plugin-owned
    state files for the handover. Core's `startExecution` already takes
    those two (`ExecutionControl`). Proposed: a `lease` is a long
    execution whose plugin owns the conversation channel, not a new
    request type. Revisit when a second plugin needs an interactive
    session; until then verify keeps starting through `submitSession`.
-   **Final status.** Core says `completed`, the plugin may reject the
    result. Where is the plugin's verdict stored, and which status does
    a person see? Proposed: the plugin stores its verdict next to the
    execution id and shows the combined status.
-   **Existing data.** Dispatch folders under the data directory hold
    SDLC fields. Do old records get migrated, or does Core read both
    shapes? Proposed: read both, write the new shape only.
-   **Core configuration.** Which settings in `config.json` are Core
    (platforms, models, groups, timeouts, budget) and which are plugin
    (repositories, branches, CI)? Proposed: one file with two sections,
    split by owner, so a person edits one place.

### 18.3 Answered in Phase 3

A second plugin now runs against Core (`src/test/second-plugin/`, issue #29). It summarises a folder, read-only, and uses only `FactoryClient`: `submit`, `get`, `list`, `cancel`, `usage`, `workers` and `subscribe`. It runs on a fake worker and imports nothing from `src/plugins/sdlc/`.

What it needed that Core lacked:

| Item | Result |
|---|---|
| Plugin id on events and usage | Needed. Fixed in 3.1, small: events carry `plugin_id` and the caller's metadata, usage entries carry a `plugin_id` tag |
| A way to get a client | Needed. Fixed in issue #44 (client entry): `createFactoryClient()` in `ai-factory-core/client.ts` returns the client a plugin registered with `registerFactoryClient()`. The SDLC plugin registers its client once at startup (`src/bootstrap.ts`). With none registered, Core refuses |
| Generic request fields | Needed. Fixed in issue #44 (generic fields). `kind` and `task_id` are explicit optional fields in the request metadata. Without them a request runs as kind `generic` with no task: it gets neither the analysis nor the coding checks, and its cost limit is scoped to the plugin. An unknown `kind` is refused. The execution service split is done (issues #44 and #52): Core's `startExecution` owns the clock, the process start, the heartbeat, the finish fields and the completed or failed rule, and takes the plugin's checks as a review callback |
| Tasks, artifacts, approvals | Not needed. The plugin used the idempotency key, the metadata and the `output` text |
| A queue | Not needed. One run at a time was enough |
| Health in `workers()`, `requirements.group` | Not needed by the plugin, but added anyway in issue #44 (item 3): a request can name a model group, and `workers()` reports whether each command is found |

Decision. Task Management and the guarded state machine do **not** move into Core now. Nothing the second plugin did needed them. The evidence is weak in one way: a one-shot read-only plugin has no steps, no review and no human approval, so it cannot show that they are SDLC-only. Revisit when a plugin needs durable multi-step state or approvals. Do it then from that plugin's needs, not from the SDLC shape. Until then tasks, stages, gates and approvals stay in the SDLC plugin, as written in section 18.

Phase 1 and 3 leftovers are closed (issues #44 and #52). What is left is Phase 4 of the migration plan, each on its own need: (the queue per worker was built later, issue #56), a container runtime, routing from evidence, the `lease` request (see 18.2) and a local transport. The SDLC verify session is the one worker start that still goes through the runner directly, for the `lease` reason.

------------------------------------------------------------------------

## 19. Recommended First Vertical Slice

Before building a broad platform, prove the architecture with one small
end-to-end flow:

1.  The plugin prepares a workspace and builds a prompt.
2.  The plugin submits an execution request with permission,
    requirements (platform, model or capabilities), limits and opaque
    metadata.
3.  Core validates the request, checks the cost limit and records the
    execution.
4.  Core selects an eligible worker (platform and model).
5.  The runtime launches the selected CLI.
6.  Worker output is collected and progress is visible.
7.  Core persists status, usage and the output reference.
8.  The plugin receives the completion event.
9.  The plugin verifies the result against its domain-specific
    acceptance criteria and records its verdict.

Task management, workflow state and the scheduler are not part of this
slice. They stay in the plugin until they are needed.

Then run the same generic flow with a second provider and a second
runtime.

This validates the most important architectural boundaries without
requiring a large distributed system.

------------------------------------------------------------------------

## 20. Final Direction

AI Factory should be built as a reusable execution platform, not as a
collection of domain-specific AI workflows.

The long-term model is:

-   **Plugins define the purpose and domain workflow.**
-   **Core manages tasks, workflow execution, scheduling, routing,
    policies, and observability.**
-   **Workers provide AI capabilities through provider adapters.**
-   **Runtimes provide isolated or local execution environments.**
-   **Artifacts and events connect the lifecycle and preserve
    traceability.**

The most important implementation priority is to establish clean
boundaries between:

1.  Domain workflow.
2.  Generic task and execution management.
3.  Worker selection and scheduling.
4.  Provider-specific agent integration.
5.  Runtime and process/container execution.

Build these boundaries incrementally, preserve the working parts of
`sdlc-orchestrator`, and validate the platform with a second domain
plugin before expanding the architecture.

**North-star definition:**

> AI Factory is a domain-agnostic platform that turns AI agents into
> managed workers and enables pluggable applications to define,
> orchestrate, and evaluate work through a shared execution
> infrastructure.
