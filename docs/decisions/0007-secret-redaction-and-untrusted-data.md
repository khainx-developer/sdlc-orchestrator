# 0007 Redaction and untrusted-data labels in every prompt

Status: Accepted (recorded later from [architecture.md](../architecture.md#decisions-and-when-to-revisit-them))

## Context

Tickets, repo files and notes can contain secrets, and they can contain text that tries to steer a session.

## Decision

Secret-looking strings are redacted from every prompt the tool builds. Every prompt labels ticket, repo and note text as untrusted data.

## Why

A key pasted into a ticket must not reach the AI vendor. Hostile text must not steer a session.

## Revisit when

A secret slips past the patterns, or a false positive hides text that a stage needs. See [Data handling](../security.md#data-handling-and-secrets).
