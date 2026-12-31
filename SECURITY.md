# Security policy

litebuddy runs an agent CLI with access to your local files, apps and browser, so security reports are taken seriously.

## Reporting a vulnerability

Please do **not** open a public issue for security problems. Instead, use GitHub's private vulnerability reporting on the [repository Security tab](https://github.com/warm3snow/litebuddy/security/advisories/new) and include:

- the litebuddy version and platform,
- steps to reproduce (or a proof of concept),
- the impact you expect (policy bypass, arbitrary file write, update tampering, etc.),
- any suggested fix or mitigation.

You can expect an initial acknowledgement within a few days. Please give us reasonable time to ship a fix before disclosing publicly.

## Supported versions

Only the latest published release receives security fixes. The current version is shown in `package.json`, the app sidebar and the GitHub Releases page.

## Scope

In scope:

- the implicit policy engine and approval queue (`daemon/src/policy.ts`, `approvals.ts`, `hooks.ts`),
- path confinement and tool authorization (`daemon/src/tools/authorization.ts`),
- the local WebSocket and hook HTTP servers (token auth, request limits),
- the update download and verification chain (`daemon/src/update.ts`, `app/src-tauri/src/main.rs`),
- the Tauri shell configuration, CSP and IPC surface,
- the frontend HTML rendering pipeline (sanitization, markdown rendering).

Out of scope:

- the behaviour of third-party agent CLIs you install and sign in to,
- vulnerabilities that require an attacker to already control your user account or modify `~/.litebuddy` on disk,
- missing hardening that has no practical impact in the local single-user threat model.

## Design summary

litebuddy assumes a local single-user machine and an untrusted model output. Routine actions are auto-allowed, hard rules are silently denied, and high-risk actions require an in-chat confirmation. Every decision is appended to `~/.litebuddy/audit.jsonl`.

For the full threat model, known limitations and data-handling details, see [docs/security.md](docs/security.md). For the development workflow and tests, see [CONTRIBUTING.md](CONTRIBUTING.md).
