# 0020 A lease is a long execution, and Core is served over loopback HTTP

Status: Accepted

## Context

Two Phase 4 items were open: the `lease` request for interactive sessions (#59) and a local transport so Core can run as its own process (#60). The vision note proposed that a lease is a long execution whose plugin owns the conversation channel, not a new request type. Only the verify session needed it, and it still starts through the plugin's runner.

## Decision

1. A lease is `lease(request, session)` on `LeasingFactoryClient`, next to `submit`. The request is the same `ExecutionRequest`. The session is plugin code with `prompt`, optional `env`, `cwd`, `prepare(control)` and `onFinish(result)`. `prepare` runs before the worker starts and may pause the work clock. `control.kill(reason)` ends the worker. `onFinish` may return `{ error }`, which fails an execution the worker finished cleanly. The error text is redacted.
2. A lease has no MCP access and no permission of its own. The permission comes from the request. A session that needs a tool server (verify) stays on the plugin's runner until a second consumer shows what the shared shape is.
3. Functions cannot cross a process boundary, so a lease is local only. A client says it can lease with `canLease(client)`.
4. Core is served by `serveFactoryClient(client)`: HTTP on `127.0.0.1` with a random bearer token, `POST /call` for `submit`, `get`, `cancel`, `list`, `workers` and `usage`, and `GET /events` as a server-sent event stream. `RemoteFactoryClient` implements `FactoryClient` over it. Only `node:http` is used.
5. The server answers 401 without the right token (compared in constant time), 404 for any other method, and 413 for a body over 4 MiB.

## Why

- A lease built on `startExecution` reuses the clock, the heartbeat and the completed or failed rule. No second execution path.
- A second consumer in `lease.test.ts` (not verify) pins the shape. Moving verify onto it is a separate step with its own risk.
- Loopback with a token needs no dependency and no certificate. A unix socket does not work the same on Windows.
- An allow list of method names means a call cannot reach anything else on the client.
- Rejected: a new request type for leases. It would duplicate submit. Rejected: serving on all interfaces or without a token. The transport can start workers.

## Revisit when

- Verify moves onto the lease, or a second plugin needs a tool server in a session.
- Core runs on another machine: then TLS, per-plugin tokens and a way to stream a lease are needed.
- A remote client needs the events after a reconnect: the stream has no replay.
