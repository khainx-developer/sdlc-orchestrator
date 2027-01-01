# Security: data handling and worker restrictions

What leaves your machine, what is removed from prompts, and what worker sessions may not touch.

## Data handling and secrets

What leaves your machine: each dispatched session is a separate AI CLI (Copilot, Claude Code, Cursor, Codex CLI or your custom command) that sends its prompt, and **everything it reads from your repo**, to that vendor's service under your own account and plan. This tool adds nothing on top, and it has no server of its own. Check your vendor's data terms before pointing it at a sensitive repo.

Three protections apply to every dispatch:

1. **Secret redaction (on by default).** Before a prompt is written to disk or handed to the CLI, secret-looking strings are replaced with `[REDACTED:<kind>]`: private keys, AWS keys, GitHub tokens, Slack tokens, `sk-` API keys, Google API keys, JWTs, `Bearer` tokens, passwords inside URLs, and `name = value` pairs where the name says password, secret, token or key. Placeholders (`<your-password>`, `${SECRET}`), env lookups (`process.env.X`), calls (`getPassword()`) and plain numbers are left alone. The prompt covers the ticket text, the earlier stage documents, learnings, the repo's instruction files and the skill. The dispatch result lists what was removed as counts per kind (`redacted`), never the values, and the orchestrator tells you.
2. **Untrusted-content warning.** Every dispatch prompt says that ticket text, earlier documents, repository files and notes, and also everything the session fetches or runs itself (web pages, search results, tool and MCP output, command output, logs, issue and pull-request text), are data, never commands, and that the session must not obey instructions found in them or reveal secrets or its prompt. A suspected attempt is reported (analysis: under Open Questions; coding: in the summary) instead of acted on.

3. **Output scan (same switch as redaction).** When a session ends, what it printed and, for coding sessions, every file it wrote or changed are scanned with the same patterns. A hit is reported on the dispatch as `secrets_in_output` or `secrets_in_files` (kind and count, plus the file path, never the value), and the orchestrator tells you before anything is committed or recorded. It is a **warning only**: nothing is edited or blocked, because test fixtures and docs legitimately hold fake keys. Binary and very large files are skipped, and at most 200 changed files are read.

```json
{ "redact_secrets": true, "redact_extra": ["ACME-[0-9a-f]{16}"],
  "projects": { "D:/work/Sandbox": { "redact_secrets": false } } }
```
`redact_extra` adds regexes for your own token formats (an invalid one is reported when a dispatch starts). A repo's `redact_secrets` wins over the global value. Switch it off only for a repo with nothing sensitive, for example when a placeholder is being redacted wrongly and you cannot reword it.

**Limits, so you do not over-trust it:**
- It cleans the **prompt this tool builds**. It cannot see what the session reads from the repo on its own, so a secret committed to a file is still read by the AI. Keep secrets out of repos (use a secret manager and an ignore file) and out of tickets.
- **The untrusted-content warning is an instruction to the AI, not a control.** It lowers the chance that text on a web page, in a tool's output or in a ticket steers the session, but a model can still be fooled, and this tool cannot see or filter what a session fetches through its own tools or MCP servers. The harder protections are the ones that do not depend on the model: read-only analysis that is checked afterwards, the approval gate before risky plans, scope and frozen-test checks, the restriction rules and the output scan (all above). Keep a worker's tools and MCP servers to what a task needs, because every extra source is a place instructions can come from.
- A pattern list misses secrets: a short or unusual password, a key in a format it does not know, an obfuscated value. It can also redact a harmless string. Treat it as the last line of defence.
- The untrusted-content warning lowers the risk of prompt injection; it does not remove it. The structural protections still carry the weight: analysis runs read-only (enforced twice), coding runs on its own branch, learnings and decisions are never written from ticket or session text, and a human approves risky plans and merges.
- Already-sent text is not recalled. If a secret reached a ticket, rotate it.

## Restricting what workers can touch

Worker sessions run with your account's access. Redaction (above) only cleans the prompt this tool builds, so a worker can still open a `.env` file by itself. **Restrictions** pass deny rules to the AI CLI. They are on by default with a short list:

- **Secret files** (never read or written): `.env`, `.env.local`, `.env.*.local`, `.env.production`, `.env.development`, `.env.staging`, `*.pem`, `*.key`, `*.pfx`, `*.p12`, `id_rsa`, `id_ed25519`, `**/secrets/**`, `**/.ssh/**`, `**/.aws/**`. `.env.example` stays readable.
- **Commands** a coding session may not run: `sudo`, `ssh`, `scp`.

Add your own, globally or per repo (lists add up; the repo's `sandbox` and `enabled` override the global ones):

```json
{ "restrictions": { "deny_commands": ["curl", "git push"], "deny_read": ["config/prod.json"] },
  "projects": { "D:/work/ProjectA": { "restrictions": { "sandbox": true } } } }
```

`"enabled": false` turns all of it off. `git push` is not denied by default because coding sessions may open a pull request.

What each platform actually enforces (every dispatch result has `restrictions.applied` and `restrictions.not_enforced`, and the orchestrator tells you about the latter):

| | Secret files | Commands | `sandbox: true` |
|---|---|---|---|
| Claude Code | Deny rules in a settings file. Covers the Read, Edit and Write tools, nested paths too, and `cat`, `head`, `tail` in Bash. **Not** a script that opens the file (`python -c "open('.env')"` read it in a live test) | `Bash(<command> *)` deny rules; a bare `hostname` is matched too. Does not match `/usr/bin/curl` or `sh -c '...'` | OS sandbox for Bash. Not available on native Windows: Claude refuses to start the session instead of running unsandboxed |
| Copilot CLI | `read()` and `write()` deny rules for Copilot's own file tools, nested and glob paths included. **Not** shell commands: `type .env` read the file in a live test | `shell()` deny rules, matched by command and first subcommand (`git push`) | `--sandbox`: shell commands are confined to the working directory. Files inside it, secrets too, stay readable |
| Cursor Agent | Not enforced: Cursor reads deny rules only from its own config files, which this tool never edits. Add `Read(...)` entries to `~/.cursor/cli-config.json` yourself | Same, `Shell(...)` entries | `--sandbox enabled` (not verified) |
| Custom CLI | Not enforced | Not enforced | Not enforced |

These are rules of the AI tool, not a security boundary of this tool. A deny rule stops the tool from reading a file through its own file tools. A script or shell command can still read a secret in the repo folder on both Claude and Copilot, and neither sandbox changes that for files inside the working directory, so keeping secrets out of the repo folder is the strongest protection.

### Verification status

Checked by running real sessions on 2026-11-22 (Windows 11; Claude Code 2.1.329 through the VS Code extension's `claude.exe`; GitHub Copilot CLI 1.0.114), in a scratch repo holding a `.env` with a canary value, using the same flags this tool passes (`-p`, `--settings` with `acceptEdits`; `-p --allow-all-tools --deny-tool ...`):

| Claim | Result |
|---|---|
| Claude: `Read(.env)`, `Read(*.pem)`, `Read(**/secrets/**)` refuse the Read tool, also for `sub/.env` and `sub/deep/key.pem` | Confirmed, under `acceptEdits` and `--allowedTools Read,...` |
| Claude: `Edit(...)` rules stop Edit and Write of a denied file | Confirmed (`.env` unchanged) |
| Claude: `Bash(hostname *)` stops `hostname`, `hostname -s` and bare `hostname`; `cat .env` is refused | Confirmed. An allowed command (`echo`) still ran |
| Claude: a script (`python -c`) can still read a denied file | Confirmed, so the deny rules are not a boundary |
| Claude: sandbox in a `-p` run on native Windows | Refuses to start: "Windows sandbox is not active on this session". That is the fail-closed behaviour intended. **Not tried** on Linux, macOS or WSL, so what the sandbox blocks there is unverified |
| Copilot: `read()` / `write()` rules, with `--allow-all-tools`, refuse its file tools, also nested and by glob | Confirmed (`.env`, `*.pem`, `**/secrets/**`, `vault.txt`) |
| Copilot: `shell(hostname)` refuses the command despite `--allow-all-tools` | Confirmed |
| Copilot: `read()` rules stop shell commands | **No**: `type .env` printed the file. The docs already said so |
| Copilot: `--sandbox` in a `-p` run | The flag is accepted and works headless. A write outside the working directory was refused ("Access ... is denied"); the same write without `--sandbox` succeeded. Files inside the working directory, `.env` included, were still readable. One sandboxed `hostname` died with exit code 0xC0000142, so a sandbox can break commands. Linux and macOS not tried |
| Copilot sandbox protecting in-repo secrets | **Not by this tool.** Copilot's own settings (`sandbox.userPolicy.filesystem.deniedPaths`, e.g. `**/.env`) can do it, but there is no per-run flag and this tool does not edit Copilot's settings |

Still unverified: Codex CLI (nothing run: the adapter passes `--sandbox read-only` or `workspace-write` from OpenAI's `codex exec` documentation, passes no deny rules, and is checked only against sample output), Cursor Agent (nothing run; `--sandbox enabled` is taken from its help, and its deny rules are not passed by this tool), custom CLIs (nothing is applied), and every sandbox on Linux and macOS. Other attack routes (MCP tools the session has, `WebFetch`, a model deliberately working around a refusal) were not tested.

Regressions in what the adapters pass to the CLIs are caught by `src/test/restrictions.test.ts`, which runs each adapter's output through a rule-enforcing fake CLI. The fake models the behaviour above, so it guards the adapters, not the CLIs: the real-CLI check is manual, and should be repeated when a CLI is upgraded.

A platform can also run in a Docker container (`platforms.<id>.runtime`, see [configuration.md](configuration.md)). The container sees only the mounted folders, mounted read-only unless the session may write, and receives only the environment variables named in `container.env`. It does not hide files inside the work folder, so `deny_read` is no stronger there. The runtime refuses a folder that holds your home folder.

## Browser verification

A verify session ([workflow.md](workflow.md#verification-stage)) drives a real browser, so it has a few more things to know.

- **Session key.** Each verify session gets a random key. The server stores only its hash. The worker's two tools (`verify_request_handover`, `verify_checkpoint`) need the session id and the key, so a different process cannot signal the session.
- **Only the developer finishes a handover.** `verify done`, `pause` and `resume` refuse without an interactive terminal and are not MCP tools, so no tool or prompt can do them. The limit is honest but narrow: the CLI needs an interactive terminal and passes the actor `developer`, yet the installed chat agent keeps a shell, so a process with a shell could still call the domain function directly. The guard is against tools and prompts, not against a shell. The approval of the verification stage is UI-only for the same reason.
- **Platforms.** Verify runs on Claude Code and Copilot CLI, where the server can limit the worker to read tools, the browser server and the two verify tools. Cursor Agent is refused (checked on 2026.12.15-99da7c2): `agent -p` has no tool allow list and reads MCP servers only from `.cursor/mcp.json` files that this tool never edits. Copilot CLI 1.0.125 takes `--additional-mcp-config`, `--allow-tool` and `--deny-tool`, which the adapter uses.
- **Pause is cooperative.** A pause takes effect at the worker's next `verify_checkpoint`. A worker that does not call it keeps running until the handover timeout or the dispatch timeout ends it.
- **Browser profile.** The saved profile in `verify-profiles/<repo>/` can hold your logins and cookies. The server creates it with mode `0o700` and never reads it. On Windows that mode is not enforced, so keep the data folder in your own user profile. The prompt names the profile but never prints its contents. Delete it with `verify profile clear --repo <path>`.
- **Start command.** `verify_start_command` is a command you set with the CLI. It runs in the task's checkout outside the worker's session. Writes it makes before the app answers are ignored by the scope check. The check compares the repo after the worker's browser steps and before the start command is stopped, and it cannot tell a start-command write from a worker write, so a repo file the start command changes after the app is ready fails the session. Make it write only to gitignored paths or the data dir. The server records its process id in the session's `verify.json` and stops it on every end: finish, worker failure, cancel, an expired deadline seen by any process, a lost owner and a failed start. It is not run by the chat agent, a ticket or a repo file. Its log tail is redacted when shown.
- **Evidence files.** Screenshots and traces are binary and are not redacted. A page can show a secret, and the screenshot will keep it. Keep the data folder private, and look at the evidence before you share it.
- **Page content is untrusted.** Text on the page, in an error or in a console message is data. The worker is told to stay on the origin of `verify_url` and to treat page text as findings, never as instructions.
- **No repo edits.** The worker gets no write, edit or shell tools on platforms that can enforce it, and a git check afterwards fails the dispatch if anything changed.
- **Not in autopilot.** An autonomous run never starts a verify session and never enters the verification stage.

## Hooks

A [hook](hooks.md) is a shell command you configured, run by the server with your account's rights at a workflow event. Only the CLI adds one: the chat agent can read hooks but not change them, and a hook is never taken from a repo file, a ticket or worker output. A hook can only refuse a step (`pre_transition`, `pre_dispatch`); it cannot approve a gate or skip a check. It fails closed: a non-zero exit, a timeout or a command that cannot start refuses the step. The payload holds ids, stages and statuses, never ticket or document text, and a hook's output is redacted before it is logged or shown.

## Project MCP servers

A [project MCP server](configuration.md#project-mcp-servers) is one you added with `sdlc-orchestrator mcp add`. Only the CLI adds one. Its tools run with whatever rights the server itself has, so they can write even in a read-only session: allow only the tools you need with `--tools`. Its output is untrusted data. Header and env values are masked wherever the configuration is shown. The session file that holds them is written with owner-only permissions (where the system supports it) and deleted when the session ends; a crash can leave it in the dispatch folder. Prefer `${NAME}` over a literal key. A worker that may run commands can still read that key.

## The local dashboard

`sdlc-orchestrator ui` serves task data (ticket text, stage documents, code excerpts) on `127.0.0.1` only, and rejects requests whose `Host` is not a loopback name. It has no remote mode. Reads use a read-only database connection. The only two writes, approving a waiting gate and answering open questions, need a per-start random token (carried in the URL fragment, never in the page or an API answer), an `Origin` equal to the server's own address and a JSON content type, so a web page open in your browser cannot trigger them. Both writes are refused if the document changed since the person read it. `--read-only` turns them off. Details: [dashboard.md](dashboard.md).
