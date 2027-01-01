# AI Factory migration plan

> Archived on 2027-01-01 and no longer updated. See [README.md](README.md) for the page that replaced it.

Step-by-step plan to move from the current code to the target in [ai-factory-architecture.md](../ai-factory-architecture.md). Core is general-purpose. The SDLC logic becomes a plugin.

**Status:** Phases 0, 1 and 2 are done, with the leftovers of Phase 1 closed (issues #44 and #52): a Core entry point for the client, explicit request fields, one execution service in Core, no worker process start outside the runtime folder, groups and health in the client. Phase 3 is done: step 3.1 (a second plugin in the tests) and step 3.2 (the decision note, section 18.3 of the vision document). Task Management and the guarded state machine stay in the SDLC plugin. Paths in the step table are the ones of the time; where a folder moved, the table says where it lives now.

## Progress

Checked against the code on 2026-12-12.

| Phase | State | Issues | Evidence |
|---|---|---|---|
| 0. Boundary | Done | #26 | `src/test/boundary.test.ts` enforces layer imports and the cycle rule |
| 1. Execution in Core | Done | #27, #44, #52 | `ai-factory-core/client.ts`, `execution/service.ts`, events, usage, groups; no SDLC words in Core; worker processes start only in `ai-runtime-adapter/runtime/` |
| 2. SDLC under `plugins/sdlc/` | Done | #28, #6 | Three product layers in `src/`; Core config split out |
| 3. Second consumer | Done | #29 | `src/test/second-plugin/`; decision note in vision 18.3 |
| 4. Later | In progress, each on its own need | #56 to #60 | Queue per worker is done (#56): `execution/scheduler.ts`, `max_concurrent`. Container runtime is done (#57): `runtime/container.ts`, Docker. Open: routing from evidence (first part done). `lease` and local transport are done (#59, #60) |
| Cleanup | Open | #61, #62 | Plugin imports of Core all go through `client.ts` (#61, done in 6 batches). Make the spawn rule precise (#62, wording and boundary checks done) |

The epic (#25) is closed. The remaining Phase 4 items are not started and each waits for a concrete need. Left from the definition of done: no direct plugin import of Core is pinned in `boundary.test.ts` any more (#61), the spawn rule is now worded as the code holds it: workers start only in the runtime folder (#62), and the verify session still starts through the runner (the `lease` item).

## Goal

Split the code into three product layers in this repository (the plan first said two folders, `src/core/` and `src/sdlc/`; the layout below is the one that shipped):

- `src/ai-factory-core/` (layer 2, Core): runs AI workers for any plugin. It knows models, usage, cost limits, events and execution records. It knows nothing about tasks, stages, git or tickets.
- `src/plugins/sdlc/` (layer 1, the plugin). It keeps the workflow, gates, prompts, guards, knowledge, autopilot and evals, and calls Core to run workers.
- `src/ai-runtime-adapter/` (layer 3): platform adapters, the `Runtime` interface and `LocalRuntime`, process helpers and restriction rules. Core runs workers through it.

Interfaces (`src/mcp`, `src/cli`, `src/ui`), `src/config` and `src/shared` stay in `src/`, beside the layers.

The outside behaviour does not change. The MCP tools, the CLI, the dashboard and the data under `~/.ai-sdlc-orchestrator/` keep working.

## Rules for every step

- One step is one reviewable change. `npm test` passes before and after it.
- A test comes first (see [AGENTS.md](../../AGENTS.md)). A rule that moves keeps its refusal test.
- No tool, CLI or stored-data change is visible to a user, unless the step says so.
- Imports go down only. Core imports only from `ai-runtime-adapter/`, `shared/` and itself. The adapter layer imports only `shared/` and itself.
- Update the docs the step touches, and record shipped work in [features.md](../features.md).
- No comments, no new dependencies, no real names.

## Target layout

```
src/
  plugins/
    sdlc/         layer 1, the plugin
      workflow/   stages, gates, autonomy, approvals, policy
      dispatch/   prompt building, checkout, guards, review, verify, FactoryClient implementation
      knowledge/ autopilot/ evals/ stores/
  ai-factory-core/   layer 2
    execution/    ExecutionRecord, execute, run-command
    groups/       model group choice and rotation on limits
    usage/        usage totals and cost limits
    events/       in-process event bus
    config/       the Core part of the config
    client.ts     FactoryClient, the only entry for plugins
  ai-runtime-adapter/   layer 3
    platforms/    one adapter per AI CLI: build command, parse output and usage
    runtime/      Runtime interface and LocalRuntime: spawn, timer, kill tree
    restrictions/ sandbox and deny rules, applied by the runtime
  mcp/ cli/ ui/  interfaces
  config/        settings
  shared/
```

In the first version of this plan the layout was `src/core/` (with `adapters/`, `runtime/`, `restrictions/`, `routing/`, `store/`, `events/`, `client.ts`), `src/sdlc/` and `src/interfaces/`. Later steps (2.1 to 2.5) moved it to the layout above.

## Contract (first version)

```
ExecutionRequest {
  idempotencyKey, pluginId, prompt,
  workspace { root, readRoots },
  permission  "read-only" | "read-write",
  requirements { platform?, model?, group? },
  limits { timeoutMs, maxCostUsd? },
  metadata
}

FactoryClient {
  submit(request) -> ExecutionRecord
  get(id, waitSeconds?) -> ExecutionRecord
  cancel(id, reason)
  list(filter)
  workers() -> platforms, models, health
  usage(filter)
  subscribe(handler)
}
```

Adapter and runtime are separate dimensions. The adapter knows the CLI and not the environment. The runtime knows the environment and not the provider.

```
Adapter { build(request) -> Invocation, parseOutput, parseUsage? }
Runtime { start(invocation, workspace, limits) -> RuntimeHandle,
          cancel(handle), status(handle), output(handle) }
```

`ExecutionRecord` has: id, pluginId, status (`queued`, `running`, `completed`, `failed`, `cancelled`, `timed_out`), worker (platform, model), timings, usage, output reference, exit information, `enforcement` and the opaque `metadata`.

`metadata` is stored and returned as is. Core never reads it. The plugin puts its own fields there (task id, stage, branch, skill version).

## Phases and steps

### Phase 0. Boundary (no behaviour change)

| Step | Change | Done when |
|---|---|---|
| 0.1 | Add a test that scans imports under `src/` and fails on a cycle between the workflow, dispatch and knowledge folders. List today's known violations as a fixed allow-list in the test | The test runs in `npm test` and lists the 6 known violations |
| 0.2 | Break each violation: move the shared function down to `shared/` or `stores/`, or pass it in as a parameter. Violations: `workflow/service` to `dispatch/verification-doc`; `workflow/hooks` to `dispatch/process`; `workflow/overlaps` to `dispatch/repo-instructions` and `knowledge/storage`; `dispatch/runner` to `workflow/hooks`; `dispatch/review-session` to `workflow/test-levels`; `dispatch/context` to `knowledge/index-block` | The allow-list is empty |
| 0.3 | Create the Core folder (then `src/core/`, now `src/ai-factory-core/` and `src/ai-runtime-adapter/runtime/`) with the files that have no SDLC imports: `process.ts`, `work-clock.ts`, `copilot-trust.ts`, `e2e-run.ts`. Add a test that Core imports only `shared/` and itself | Boundary test passes. Imports updated |

### Phase 1. Execution in Core

| Step | Change | Done when |
|---|---|---|
| 1.1 | Define `ExecutionRecord` and an adapter from the existing `DispatchMeta`. Fields that are SDLC (task id, branch, skill and requirement version, kind) move into `metadata`. The store reads both the old and the new shape and writes the new shape | A test loads an old `meta.json` and a new one and both read the same |
| 1.2 | Move `platforms.ts` into `core/adapters/` and `restrictions.ts` into `core/restrictions/` (now `ai-runtime-adapter/platforms/` and `ai-runtime-adapter/restrictions/`). Replace the request `mode` (`analysis`, `coding`, `verify`) with `permission` and keep a small mapping in the plugin. Tests keep using fake worker CLIs | Every platform test passes, and Core has no `analysis` or `coding` word |
| 1.3 | Move usage and group rotation into Core (`stores/usage.ts`, `group-cursor.ts`, the platform and model choice in `dispatch/context.ts`). Add a generic `maxCostUsd` per request. The per-task budget stays in the plugin and is computed from Core's usage | A request over its cost limit is refused, and the refusal has a test |
| 1.4 | Add the in-process event bus and the events `execution.queued`, `started`, `completed`, `failed`, `cancelled`. Hooks become a plugin subscriber, replacing the direct calls in the runner | Hooks still fire at the same moments, and a hook can still refuse a dispatch |
| 1.5 | Split `runner.ts` in two. First, lift the SDLC parts out: git (`ensureBranch`, `resolveBase`), the per-kind `verify*` calls, the per-task budget check and the hook calls. Second, move spawn, timer, kill tree and lost-process detection behind a `Runtime` interface with `LocalRuntime` as the only implementation (`process.ts`, `work-clock.ts`, `copilot-trust.ts` and `e2e-run.ts` from 0.3 become its helpers). The execution service picks an adapter and a runtime and records the result. The plugin's pipeline wraps `submit` and runs the checks when `completed` arrives | Core has no git, no task id and no stage, and no worker process starts outside the runtime folder (`ai-runtime-adapter/runtime/`). A test runs the same adapter through a fake runtime. The old combined statuses (for example `read_only_violation`) are unchanged for the orchestrator |
| 1.6 | Add `FactoryClient` and switch the plugin's dispatch layer to call it. The `dispatch_*` MCP tools keep their names and results | Existing dispatch tests pass unchanged. A new contract test runs the client against a fake worker |
| 1.7 | Make the test dispatch (`startTestDispatch`) a generic "run a command" execution so Core also runs plain commands | The test-run tool works as before |

### Phase 2. Move the SDLC code under `src/plugins/sdlc/`

| Step | Change | Done when |
|---|---|---|
| 2.1 | Move `workflow/`, `knowledge/`, `autopilot/`, `evals/` and the SDLC parts of `dispatch/` and `stores/` under `src/sdlc/` (now `src/plugins/sdlc/`). Pure moves, no logic change, one folder per commit | Tests pass after each move |
| 2.2 | Split `config.ts`: the Core part (platforms, models, groups, timeouts, budget, restrictions) and the plugin part (repos, branches, CI, per-repo settings). Keep one file for the user and a tool to read it as before | `docs/configuration.md` updated. Old config files still load |
| 2.3 | Extend the boundary test: `src/core/` imports nothing from `src/sdlc/` or `src/interfaces/`, and `src/sdlc/` reaches Core only through `core/client.ts` (now `src/ai-factory-core/` imports nothing from `src/plugins/sdlc/` or the interfaces, and the plugin reaches Core only through `ai-factory-core/client.ts`), and its exported types | The test passes and runs in `npm test` |
| 2.4 | Update `docs/architecture.md`, the layer table in `AGENTS.md`, `docs/mcp-servers.md` (only if a name changed) and the skills in `.claude/skills/` that name paths | Docs match the code |

### Phase 3. Prove it with a second consumer

| Step | Change | Done when |
|---|---|---|
| 3.1 | Write a very small second plugin in the tests (for example: summarise a folder, read-only) that uses only `FactoryClient`. It lives in `src/test/`, not in the product | It runs on a fake worker without importing anything from `src/plugins/sdlc/` |
| 3.2 | List what the second plugin needed that Core lacked (tasks, artifacts, approvals, a queue). Decide from that list whether Task Management and the guarded state machine move into Core | A short decision note is added to the vision doc |

### Phase 4. Later, each on its own need

- Concurrency limits and a queue per worker (Scheduler). Done (#56): an in-memory queue, first in first out, with a limit per platform (`platforms.<id>.max_concurrent`, or a global `max_concurrent`), a queue timeout and cancel while queued. Left out: priorities, dependencies, a durable queue.
- Container runtime as a second `Runtime` implementation. Done (#57): `ContainerRuntime` in `ai-runtime-adapter/runtime/container.ts`, run through Docker. The adapters are unchanged. `ProcessSpec` got an optional `workspace` (root, read folders, writable) and optional `limits`; `start` may return `enforcement` lines. Windows hosts work through `/mnt/<drive>` path mapping and rewriting. Left out: images (only an example Dockerfile), CLI login folders, cleanup of containers orphaned by a crash, other engines (Podman should work with the same commands but is not tested), a remote runtime.
- Routing from evidence (the usage and review-outcome stores already hold some). First part done (#58): `assessments --by-tier` reports first-pass rate, retries and spend per tier. Left: using it to adjust thresholds, and review outcomes per tier.
- The `lease` request for interactive sessions. Done (#59, ADR 0020): `lease(request, session)` on `LeasingFactoryClient`, tested with a second consumer. Left out: MCP access in a lease, and moving the verify session onto it.
- A local transport so Core can run as its own process. Done (#60, ADR 0020): `serveFactoryClient` and `RemoteFactoryClient`, loopback HTTP with a bearer token. Left out: TLS, a remote machine, event replay after a reconnect, and starting Core as a separate process from the CLI.

## Risks and how the plan handles them

| Risk | Handling |
|---|---|
| The combined status the orchestrator sees changes, and the chat agent or its skills break | Step 1.5 keeps the old statuses. A test compares the status for each guard (read-only, scope, frozen tests, branch, spec wrong, timeout) before and after |
| Old `meta.json` files in `~/.ai-sdlc-orchestrator/dispatches/` stop loading | Step 1.1 reads both shapes. Tests use a temporary data dir with an old record |
| A big move hides a logic change | Phase 2 moves are pure moves in separate commits. Logic changes happen only in Phase 1 |
| Hooks fire in a different order or twice | Step 1.4 keeps the existing hook tests and adds one for order and for refusal |
| Core grows SDLC words again | The boundary test (0.3, 2.3) and a search for `task`, `stage`, `branch` and `ticket` inside `src/ai-factory-core/` in the checklist |
| The `verify` session needs a live handover that one-shot `submit` cannot give | It stays in the plugin and keeps using the runner directly until the `lease` request exists (Phase 4). The plan does not move it earlier |
| The runtime interface is shaped only by the local case and does not fit containers | Keep it to start, cancel, status and output, with the workspace and limits passed in. The fake runtime test in 1.5 checks that no adapter reaches around it. Phase 4 adjusted it when the container runtime became real (#57): two optional spec fields and one optional return field, and `Runtime` kept its four methods |
| Someone reads "no spawn outside the runtime folder" as "no `child_process` anywhere else" | The rule is about worker AI processes only. Git, precheck, security, CI detection and CLI helpers run short commands and are allowed. `boundary.test.ts` keeps Core free of `child_process` and pins the plugin's list |
| Windows path and process differences | Process helpers move as they are. Tests keep using `node:path` and fake `.mjs` workers |

## Order of work and size

The order is 0.1, 0.2, 0.3, then 1.1 to 1.7, then Phase 2, then Phase 3. Phase 0 is small and low risk. Steps 1.5 and 1.6 carry the most risk and need the most care. Phase 2 is large in lines changed but mechanical.

## Definition of done for the migration

- `src/ai-factory-core/` has no import from `src/plugins/sdlc/` or the interfaces, and a test proves it.
- The SDLC plugin starts every worker through `FactoryClient`.
- Worker AI processes start only in `ai-runtime-adapter/runtime/`, and adapters never start one. `src/ai-factory-core/` imports no `node:child_process`. The plugin may use `child_process` only in an explicit list of files (git helpers, precheck, security, shape check, CI detection, evals, knowledge storage and the workflow service), pinned in `boundary.test.ts`, which may only shrink. The CLI install, setup and ui commands and `shared/knowledge-freshness.ts` also use it; none of them starts a worker.
- `grep` for `task_id`, `stage`, `branch`, `skill_version` in `src/ai-factory-core/` finds nothing.
- All existing tests and `evals check` pass. No user-visible change in the tools, CLI, dashboard or stored data.
- A second plugin in the tests runs against Core without touching SDLC code.
- `docs/architecture.md` and `AGENTS.md` describe the new layout.
