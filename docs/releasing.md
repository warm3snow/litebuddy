# Releasing litebuddy

litebuddy follows [Semantic Versioning](https://semver.org/) (e.g. `0.1.11`) and [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## Version locations

The version is kept in sync across code, docs, site and CI by `scripts/release.ts`:

- `package.json`, `daemon/package.json`, `app/package.json`
- `app/src-tauri/tauri.conf.json`, `app/src-tauri/Cargo.toml`, `app/src-tauri/Cargo.lock`
- `daemon/src/protocol.ts` (`VERSION`), `daemon/src/mcp-server.ts` (`serverInfo.version`)
- `scripts/build.sh` (DMG name), `.github/workflows/release.yml` (asset names)
- `app/src/index.html`, `README.md`, `README.zh-CN.md`
- `site/index.html`, `site/llms.txt`, `site/llms-full.txt`, `site/sitemap.xml` (`lastmod`)

## Checklist

1. Make sure `master` is green in CI.
2. Bump the version and add the changelog section:

   ```bash
   bun run scripts/release.ts bump 0.1.11 --date 2027-01-05
   ```

   This updates every version string above, inserts a `## [0.1.11] - 2027-01-05` template in `CHANGELOG.md` and updates `site/sitemap.xml`'s `lastmod`. Fill in Added / Changed / Fixed and the release artifact names (keep the `## [Unreleased]` section).
3. Verify:

   ```bash
   bun run check:versions
   bun run typecheck
   bun run test:daemon
   bun run test:app
   ```

   Optionally run `bun run test:e2e` and `bun run scripts/build.sh` locally on macOS.
4. Update docs for any behaviour changes and review `git diff --check` and `git status`.
5. Commit the release (`release: v0.1.11`) and push `v0.1.11`:

   ```bash
   git tag v0.1.11
   git push origin master v0.1.11
   ```

6. The `Release` workflow builds macOS x64/arm64 DMG, Linux DEB/AppImage and Windows NSIS packages and publishes the GitHub Release using the matching `CHANGELOG.md` section as release notes. Pushing site changes also deploys GitHub Pages.
7. Verify the release assets and the in-app update flow against the new tag.

## CI gotchas

- Releases pin Bun 1.3.3: Bun 1.4+ embeds a much larger runtime in the compiled daemon. `scripts/build.sh` warns when a newer Bun is used; set `BUN_BIN=/path/to/bun` to choose a binary.
- macOS DMGs use `hdiutil create -volname litebuddy -fs HFS+ -format ULMO`; CI retries transient `Resource busy` failures with backoff. Keep the retry loop when touching packaging.
- Release builds sign the app ad-hoc with a stable designated requirement (`=designated => identifier "com.litebuddy.app"`) so Accessibility/Screen Recording TCC grants survive rebuilds. Do not replace with a plain ad-hoc signature.
- `scripts/build.sh` prepends `/usr/bin` to `PATH` because a non-Apple `/usr/local/bin/xattr` can break Tauri bundling.
- macOS matrix jobs may queue; Linux/Windows finish faster. Publishing runs only after all platforms succeed.
- Never commit build artifacts (`dist/`, `target/`, `helper/bin/`, `app/src-tauri/binaries/`, `app/src-tauri/resources/bin/`).
