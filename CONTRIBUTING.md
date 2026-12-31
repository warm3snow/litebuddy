# Contributing to litebuddy

Thanks for your interest in improving litebuddy. It is a free, local-first desktop agent, and contributions of code, docs, agent specs and bug reports are welcome.

## Before you start

- Read [AGENTS.md](AGENTS.md) for product constraints and implementation rules.
- Read [docs/development.md](docs/development.md) for architecture, local setup, testing, protocol and documentation conventions.
- For security issues, follow [SECURITY.md](SECURITY.md) instead of opening a public issue.

## Development setup

```bash
bun install
(cd daemon && bun install)
bun run test:daemon
bun run typecheck
bun run test:app
bun run test:e2e
bun run check:versions
```

Requirements: Bun 1.3.x (release builds pin 1.3.3), Rust stable, Xcode Command Line Tools on macOS.

## Making a change

1. Open an issue or start a discussion for larger changes so the approach can be agreed first.
2. Keep changes focused; avoid unrelated refactors or new abstractions.
3. Engine changes belong in `daemon/`; keep `app/src/js/` and `daemon/src/protocol.ts` aligned.
4. Add or update tests: `daemon/test/*.test.ts` for daemon behaviour, `app/test/` for pure frontend modules.
5. For UI or daemon behaviour changes, run `bun run test:e2e` and verify the real app window on macOS. Runtime/provider checks need a real installed CLI, not the mock daemon.
6. Update docs (`docs/`, both READMEs, `site/llms.txt`, `site/llms-full.txt`, `CHANGELOG.md` under `[Unreleased]`) when behaviour or versions change.

## Commit and PR guidelines

- Use clear, imperative commit subjects, e.g. `fix: reject query-string hook tokens`.
- One logical change per PR; describe the motivation, the user-visible effect and how you verified it.
- Include the verification commands you ran and their results.
- Do not commit generated output (`node_modules/`, `dist/`, `target/`, `app/src-tauri/gen/`, `app/src-tauri/binaries/`, `app/src-tauri/resources/bin/`, `helper/bin/`, `*.db`, `test-results/`, `playwright-report/`).
- Never loosen the policy guard, path confinement, approval checks or update verification to make a test pass.

## Reporting bugs and requesting features

Use the GitHub issue templates. For agent-specific problems, include the agent CLI name and version, the platform, the session's trace or `~/.litebuddy/logs/daemon.log` excerpt, and whether the agent works outside litebuddy.

## Code of conduct

Be respectful and constructive. Harassment or discrimination is not tolerated.

## License

By contributing you agree that your contributions are licensed under the [MIT License](LICENSE).
