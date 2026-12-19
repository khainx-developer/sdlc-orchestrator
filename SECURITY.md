# Security policy

## Supported versions

The project is at version 0.1.0 with no tagged release. Fixes are made on `main` only.

## Reporting a vulnerability

Do not open a public issue for a vulnerability.

Use GitHub's private reporting: on the repository page, open the **Security** tab and choose **Report a vulnerability**. If that option is not shown, open a public issue that says only that you have a security report and asks for a private way to send it. Put no details in it. The maintainer will reply there.

Please include what you found, how to reproduce it, the version or commit, and your OS and Node version. Do not include real secrets or other people's data.

This is a one-person project, so there is no guaranteed response time. Reports are read and answered as soon as the maintainer can.

## What is in scope

The tool runs AI CLIs on your machine under your account, so the areas that matter most are the ones in [docs/security.md](docs/security.md): secret redaction, the read-only rules for analysis sessions, the restriction rules, the hooks, the local dashboard server, and the container runtime. That document also lists the known limits, such as the untrusted-content warning being an instruction to the model and not a control.

Problems in the AI CLIs themselves, or in a model's behaviour, belong with their vendors.
