# Releases

## 0.1.2 — 2026-12-07

### Summary

Add `docnexus init` to register a PRD folder from the terminal, skip markdown that is rarely a PRD by default, and document installing from npm.

### Changes

- Add `docnexus init [folder]` (default: the current directory). It registers the folder, writes the managed DocNexus block into the folder's `AGENTS.md` and `CLAUDE.md` (`--skip-context-files` leaves them alone), and prints the prompt to give the agent. It makes no LLM calls, and running it again changes nothing. A folder with no markdown fails with a hint to write a first PRD.
- Skip `README.md`, `CHANGELOG.md`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `SECURITY.md`, `LICENSE.md`, `AGENTS.md`, `CLAUDE.md`, `GEMINI.md` and hidden folders at any depth by default, case-insensitively. `.gitignore` and `.docnexusignore` apply after these defaults, so a negation such as `!README.md` brings a file back.
- README: add an Install section (`npx -y @kaishj91/docnexus-mcp setup`, `init`, a manual MCP config entry), and document `init` and the default skips.

### Compatibility

- A project that indexed one of the newly skipped files reports it as removed (`stale: true`) until you re-index and rebuild it. To keep indexing such a file, add a negation like `!README.md` to `.docnexusignore`.
- MCP tools and their arguments are unchanged.

### Verification

- `npm run typecheck` — passed
- `npm test` — 6 files, 49 tests passed (adds default-ignore, `init` and empty-folder tests)
- `npm audit --omit=dev --audit-level=moderate` — 0 vulnerabilities
- `npm run check:package` — passed: `@kaishj91/docnexus-mcp@0.1.2`, 41 files
- `actionlint` on both workflows — passed; `npm publish --dry-run` — tag `latest`, public access
- Upgrade check — a project that had indexed `README.md` reports `stale: true` with 1 removed doc, and `stale: false` after re-indexing
- `npx -y` on the packed tarball — `docnexus-mcp init` on a copy of the test fixtures registers 4 docs (2 ignored, including the README), writes `AGENTS.md` and `CLAUDE.md`, and prints the agent prompt; a second run changes nothing

## 0.1.1 — 2026-12-07

### Summary

First version published by the release workflow, which validates the npm trusted publisher configuration. The package contents are the same as 0.1.0 apart from the version.

### Changes

- Bump the version to 0.1.1 so the release workflow publishes through npm trusted publishing. 0.1.0 was published by hand.
- Correct the one-time maintainer setup notes under 0.1.0 to match what was done: `0.0.0-stage` and `0.1.0` published by hand, trusted publisher added on npmjs.com, `v0.1.0` tagged by hand.
- No application source changes.

### Compatibility

- No behavior change. 0.1.1 carries an npm provenance attestation; 0.1.0 does not.
- Merge before 2026-12-09 11:11 UTC. The trusted publisher configuration expires then unless a publish through it succeeds.

### Verification

- `npm run typecheck` — passed
- `npm test` — 6 files, 46 tests passed
- `npm audit --omit=dev --audit-level=moderate` — 0 vulnerabilities
- `npm run check:package` — passed: `@kaishj91/docnexus-mcp@0.1.1`, 41 files
- Release-job version check — `0.1.1` is not on npm, so the workflow publishes it; `npm publish --dry-run` — tag `latest`, public access

## 0.1.0 — 2026-12-07

### Summary

First npm release, as `@kaishj91/docnexus-mcp`. From now on every push to `main` publishes the `package.json` version automatically, once the full CI suite passes.

### Changes

- Name the npm package `@kaishj91/docnexus-mcp` (public, scoped). Add the `docnexus-mcp` command and keep `docnexus` as an alias. The MCP server name (`docnexus`), the tool names and `~/.docnexus` are unchanged.
- Ship only `dist/`, `README.md` and `LICENSE`. Without a `files` list the tarball also carried `src/`, `test/`, `scripts/`, the build spec, the agent instruction files and the editor workspace.
- Make `build` delete `dist/` before compiling, so stale output from removed sources cannot ship. `prepack` runs the build.
- License the project under MIT (`LICENSE`). It was `UNLICENSED`.
- Make `docnexus setup` register `npx -y @kaishj91/docnexus-mcp mcp` (and the same command for `--hook`) instead of absolute paths to the Node binary and to `cli.js`. Those paths broke when the npx cache was cleared or Node was upgraded, and they kept editors on the copy that ran `setup`.
- Report the `package.json` version as the MCP server version (it was hardcoded to `0.2.0`).
- Raise `engines.node` from `>=20` to `>=22.12`, the minimum that `commander@15` supports.
- Add `.github/workflows/ci.yml`. It runs on pull requests and on pushes to other branches, and can be called by other workflows: typecheck, tests, production dependency audit and package check.
- Add `.github/workflows/release.yml`. On push to `main` it runs CI (through `workflow_call`), publishes with npm trusted publishing (OIDC, no stored npm token), then pushes an annotated `vX.Y.Z` tag.
- Skip publishing when the version is already on npm, so pushes without a version bump and workflow reruns finish without republishing.
- Run releases one at a time without cancelling, so an older commit can never publish after a newer one and move `latest` backwards.
- Give the publish job only `contents: read` and `id-token: write`, install with `--ignore-scripts`, and keep git credentials out of it. A separate job with `contents: write` pushes the tag.
- Add `npm run check:package`. It packs the tarball and fails on a missing bin target, a missing required file, a development-only path, or a `dist/` file with no matching source.
- Fail `npm test` when the newest `RELEASE.md` heading, `package-lock.json` or the MCP server version disagree with `package.json`.

### Compatibility

- Install with `npx -y @kaishj91/docnexus-mcp` (starts the MCP server over stdio) or `npm install -g @kaishj91/docnexus-mcp`.
- Rerun `docnexus setup` to replace entries written by earlier source builds, which pointed at absolute paths. From a source checkout, `setup` now registers the published package too: to test unreleased changes, point the editor at your local `dist/cli.js` by hand.
- Editors pick up new releases on their next start, because `npx` resolves the latest version.
- The optional `--hook` now starts through `npx`, which takes about 0.7 s per Edit/Write instead of about 0.05 s.
- Claude Code on native Windows needs a `cmd /c` wrapper around `npx`. `setup` does not add it; edit the entry by hand.
- Node 20 is no longer supported. It could not run `commander@15` before this release either.
- To release, bump `version` in `package.json` and `package-lock.json` (`npm version <patch|minor|major> --no-git-tag-version`) and add a matching `## X.Y.Z — YYYY-MM-DD` section at the top of this file in the same pull request.
- One-time maintainer setup, done on 2026-12-07. npm can configure a trusted publisher only for a package that already exists:
  1. `0.0.0-stage` and `0.1.0` were published by hand as `kaishj91`, from a clean clone rather than a working tree with local edits.
  2. The trusted publisher was added on npmjs.com: package Settings → Trusted Publisher → GitHub Actions, `minhtrancmvn/docnexus`, workflow `release.yml`, no environment, `npm publish` allowed. `npm trust github @kaishj91/docnexus-mcp --file release.yml --repo minhtrancmvn/docnexus --allow-publish` does the same; without `--allow-publish`, configurations created after 2026-09-03 default to staged publishing only.
  3. A new configuration expires unless a publish through it succeeds within 2 days. 0.1.1 is that first workflow publish.
  4. The `v0.1.0` tag was pushed by hand, because the release workflow tags only the versions it publishes.
- If the configuration ever expires, delete it, add it again, and merge a version bump within 2 days. For a new package name, first publish a placeholder by hand: `npm version 0.0.0-bootstrap --no-git-tag-version && npm publish --tag bootstrap` (npm 11 requires `--tag` for prereleases).
- npm generates provenance attestations for the versions the workflow publishes, because the repository is public. 0.1.0 was published by hand and has none.
- Trusted publishing binds to the workflow filename, not to a branch: anyone with push access can publish by editing `release.yml` on any branch. To limit publishing to `main`, add a GitHub environment with a deployment branch rule and pass `--environment` to `npm trust`.

### Verification

- `actionlint .github/workflows/ci.yml .github/workflows/release.yml` — passed
- `npm run typecheck` — passed
- `npm test` — 6 files, 46 tests passed
- `npm audit --omit=dev --audit-level=moderate` — 0 vulnerabilities
- `npm run check:package` — passed: 41 files, about 60 kB (was 77 files with no `files` list)
- `check:package` negative cases — fails when `src` is shipped and when `dist/` holds a file with no source; the release-metadata test fails when `package.json` is bumped without a `RELEASE.md` section
- Publish-job simulation in a clean copy (`npm ci --ignore-scripts`, `npm publish --dry-run`) — passed: `@kaishj91/docnexus-mcp@0.1.0`, tag `latest`, public access
- `npx -y` on the packed tarball — `docnexus-mcp --help` and the `docnexus` alias run; an MCP `initialize` over stdio returns `{"name":"docnexus","version":"0.1.0"}`; `setup --editors claude --hook` into a throwaway HOME writes `{"command":"npx","args":["-y","@kaishj91/docnexus-mcp","mcp"]}` and the hook `'npx' '-y' '@kaishj91/docnexus-mcp' 'hook'`
