# Releases

## 0.1.8 — 2026-12-16

### Summary

Automatic patch release since v0.1.7: 1 change.

### Changes

- fix: keep field names on one line in the ERD details table

### Verification

- Published by the release workflow from dafbf67 after CI passed: typecheck, tests, audit, and the package check.

## 0.1.7 — 2026-12-16

### Summary

Automatic patch release since v0.1.6: 1 change.

### Changes

- feat: resizable side panels in Analyze and ERD views

### Verification

- Published by the release workflow from d8a50fb after CI passed: typecheck, tests, audit, and the package check.

## 0.1.6 — 2026-12-16

### Summary

Automatic patch release since v0.1.5: 3 changes.

### Changes

- ci: publish to npm automatically whenever main changes the package
- docs: record the automatic release design
- feat: interactive ER diagram tab in the browser UI

### Verification

- Published by the release workflow from 1cf05a2 after CI passed: typecheck, tests, audit, and the package check.

## 0.1.5 — 2026-12-16

### Summary

Add `docnexus --version`, `docnexus version` and `docnexus update`, so you can see which version you run and update it from the command line.

### Changes

- Add `docnexus --version` (also `-V`): prints the installed version, instantly and offline. Before, `docnexus version` fell through to the default `mcp` command and failed with "too many arguments for 'mcp'".
- Add `docnexus version`: prints the version and the Node version, then asks npm for the latest release and says whether an update is available. It has a 4 second timeout and reports an unreachable registry instead of failing. `--offline` skips the check and `--json` prints JSON. It runs only when typed, never at startup or inside the MCP server.
- Add `docnexus update`: for a global install it runs `npm install -g @kaishj91/docnexus-mcp@latest` after a y/N prompt (`--yes` skips the prompt, `--dry-run` only shows the command, and without a terminal it refuses unless `--yes` is given). An npx cache, a project's `node_modules`, a source checkout (including an `npm link`) and an unknown install get instructions instead, because running npm there would not change what is running. It never uses `sudo`, returns npm's exit code on failure, and tells you to restart the MCP server and any running `docnexus ui` afterwards.
- `docnexus update` prints a read-only heads-up when the docnexus entry in a Kiro, Claude Code, Cursor or VS Code MCP config runs the package through `npx` without `@latest`, or pins a version. It never edits a config.

### Compatibility

- No change to MCP tools, their arguments, the other CLI commands, or the files under `.docnexus/`.
- Lowercase `-v` is not an alias for `--version`.
- Existing installs do not have these commands. Update once by hand: `npm install -g @kaishj91/docnexus-mcp@latest`. From then on, `docnexus update` does it.
- An MCP config that runs `npx -y @kaishj91/docnexus-mcp mcp` follows whichever copy npx finds (a global install if there is one). Use `@kaishj91/docnexus-mcp@latest` in the args to have npx look up the latest release each time the server starts.

### Verification

- `npm run typecheck` — passed
- `npm test` — 9 files, 88 tests passed (adds version comparison, registry lookup, install classification, config hints, and every update path)
- `npm audit --omit=dev --audit-level=moderate` — 0 vulnerabilities
- `npm run check:package` — passed: `@kaishj91/docnexus-mcp@0.1.5`
- `actionlint` on both workflows — passed; `npm publish --dry-run` — tag `latest`, public access
- A fake 0.0.9 global install in a temporary npm prefix: `docnexus update --dry-run` showed the command, running without a terminal or `--yes` refused, and `docnexus update --yes` installed the published latest and reported it
- `npx -y` on the packed tarball — `--version`, `version --offline` and `update --dry-run` run

## 0.1.4 — 2026-12-11

### Summary

Fix `docnexus tree` failing without a path, and redesign the optional browser UI.

### Changes

- `docnexus tree` takes an optional folder and defaults to the current directory, like `init`, `check` and `export`. Before, running it with no argument failed with "missing required argument 'path'".
- Redesign `docnexus ui`: a black ground with mono spec-sheet labels, orange used only as a signal, dot-matrix numerals for the doc, entity and edge counts, and an index status light that pulses orange when PRDs changed since the build.
- Results show a summary card, a severity chip per PRD (HIGH solid orange, MEDIUM orange outline, LOW grey), the connection path as a chain of typed nodes, and a Copy button for each PRD path.
- The graph has a blueprint grid, node types told apart by shape, labels that keep their size when zoomed out, zoom and fit controls, type filters, a node detail panel, and orange edges for the selected node. Clicking a node selects its result card, and clicking a card selects its node. `Esc` clears the selection and `Ctrl/Cmd+Enter` runs Analyze.
- The page is still fully self-contained: no web fonts, CDN files or images, and an inline favicon so the browser no longer requests `/favicon.ico`. A test enforces this.
- Layout works from 390 px wide up, respects `prefers-reduced-motion`, and shows an empty state that explains what Analyze does.

### Compatibility

- No change to MCP tools, their arguments, the CLI commands other than `tree`, or the files written under `.docnexus/`.
- The UI uses Geist and Geist Mono if they are installed, and otherwise falls back to system UI and monospace fonts.

### Verification

- `npm run typecheck` — passed
- `npm test` — 7 files, 68 tests passed (adds page self-containment, script compilation and `esc()` tests)
- `npm audit --omit=dev --audit-level=moderate` — 0 vulnerabilities
- `npm run check:package` — passed: `@kaishj91/docnexus-mcp@0.1.4`
- `actionlint` on both workflows — passed; `npm publish --dry-run` — tag `latest`, public access
- Headless Chrome driven over the DevTools protocol against a nine-doc demo project: load, Analyze, node and card clicks, type filters, zoom, `Esc`, the empty-draft error, no horizontal overflow at 390 and 1024 px, reduced-motion layout, and zero console errors
- `npx -y` on the packed tarball — `docnexus-mcp tree` with no argument lists the files; `ui` serves the new page

## 0.1.3 — 2026-12-11

### Summary

Add four tools borrowed from GitNexus (change detection, consistency checks, data dictionary and ER diagram export, and path tracing), and rewrite the `AGENTS.md` / `CLAUDE.md` block so agents keep the index current without being asked.

### Changes

- Add `prd_detect_changes`. After PRDs are edited and re-extracted, it lists what changed in each PRD (fields, types, constraints, rules, relationships; added, removed, moved docs) and which other PRDs each change hits, with a baseline severity and a snippet. A removed field another PRD uses is HIGH; a new required field is MEDIUM for PRDs that use the entity. Each build now saves `.docnexus/baseline.json` to compare against.
- Add `prd_check` and `docnexus check [folder]`: entities referenced but never defined or defined in several PRDs, type and required/optional conflicts, differing constraints, rules that point at nothing, broken links, orphan and unextracted PRDs. The CLI exits 1 on error-level findings.
- Add `prd_export` and `docnexus export [folder] --out <dir>`: a markdown data dictionary and a Mermaid ER diagram (`erd.mmd`, plus `erd.md` for previews), for all entities or a subset. Generated markdown starts with `<!-- docnexus:generated -->` and is never indexed as a PRD.
- Add `prd_trace`: the shortest connection between two entities, fields, rules, or PRDs, preferring domain edges over "both appear in the same PRD".
- Rewrite the managed block that `docnexus init` writes into `AGENTS.md` and `CLAUDE.md` as triggers: check status and index when starting work, run `prd_impact` before editing a PRD, and after any PRD change refresh the index, run `prd_detect_changes`, and rebuild. `init` notes when the PRD folder is nested inside a repo whose agents may only read the root `AGENTS.md`.
- Find a registered project by a symlinked path (for example macOS `/var` and `/private/var`).

### Compatibility

- Existing MCP tools and their arguments are unchanged. The server instructions mention the new tools.
- Indexes built by 0.1.2 have no `baseline.json`; `prd_detect_changes` falls back to the extraction cache until the next `prd_build_graph` writes one.
- Re-run `docnexus init` in a PRD folder to get the new `AGENTS.md` / `CLAUDE.md` block. Only the text between the `docnexus:start` and `docnexus:end` markers is replaced.
- Markdown whose first line is `<!-- docnexus:generated -->` is now skipped when scanning.

### Verification

- `npm run typecheck` — passed
- `npm test` — 7 files, 66 tests passed (adds change detection, checks, export, trace, symlinked-path and context-block tests)
- `npm audit --omit=dev --audit-level=moderate` — 0 vulnerabilities
- `npm run check:package` — passed: `@kaishj91/docnexus-mcp@0.1.3`, 49 files
- `actionlint` on both workflows — passed; `npm publish --dry-run` — tag `latest`, public access
- Mermaid 11.17 in headless Chrome parses and renders generated ER diagrams, including names with spaces, apostrophes, leading digits, and quoted labels
- Upgrade check — a project built with 0.1.2 runs `prd_detect_changes` (falls back to the extraction cache) and `prd_check` with this build; `docnexus init` replaces the old block
- `npx -y` on the packed tarball — `init` registers the test fixtures and writes the new block; `--help` lists `init`, `check`, `export`, `tree`, `mcp`, `ui`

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
