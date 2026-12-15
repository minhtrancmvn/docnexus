# Build decisions (autonomous session)

Decisions I made while building without review, newest last. Each is reversible; flag any you disagree with.

1. **Project layout:** the TypeScript package lives at the repo root (`src/`, `test/`, `package.json`), not in a subfolder. `GitNexus/` stays untouched and gitignored.
2. **Toolchain:** TypeScript (npm resolved v7), vitest, `commander`, `zod`, `ignore`, `marked`, `graphology`. LLM calls use plain `fetch` against Anthropic/OpenAI HTTP APIs, no SDKs.
3. **One doc per LLM request** (concurrency 5) instead of the spec's "batch 5-10 docs per request". Reason: simpler validation, per-doc failure isolation and per-doc caching. Revisit if cost matters.
4. **Review gate default is "after extraction"** as in the spec, so the first `docnexus index` run pauses and writes `.docnexus/review.json`; rerun with `--approve`, or pass `--review off`.
5. **Whole-run lock:** `index.lock` is held for the entire index run, not only the write, so two indexers can't double-spend LLM calls.
6. **Rule targets:** a rule's `applies_to` only attaches to entities already in the model. It never creates new entities.
7. **Role overrides** in review.json are keyed `docPath::entityKey` (per document), since a role is a property of a doc/entity pair.
8. **No git commits** were made. Everything is uncommitted in the working tree.
9. **BRD to PRD rename, and spec text fixes:** README/spec say PRD throughout. The README cache path `.brd-graph/` became `.docnexus/` to match the spec. The expanded acronym is "Product Requirements Document". I kept `business-requirements/` in the spec's example folder layout because that is a real repo path, not the acronym.
10. **Generated `AGENTS.md` / `CLAUDE.md` are never indexed.** The loader always skips those two files at the folder root. Found by a test: the first index wrote them, and the second run treated them as PRDs and re-extracted them. `--skip-context-files` opts out of writing them. MCP `prd_reindex` never writes them.
11. **Review file is tied to extractions, not raw docs.** `review.json` stores a hash of all extractions. Editing a doc without changing what the LLM extracts doesn't invalidate it. Adding or removing docs does.
12. **LLM merge pass is cached** in `.docnexus/merge-cache/` by input hash, so reruns and `--approve` cost nothing and the merges stay stable. `--force` bypasses it.
13. **Keyless runs work when everything is cached.** The provider is resolved lazily. With no API key, indexing skips the LLM merge pass (logs a warning) and fails only if some doc actually needs extraction.
14. **Severity has two layers (Step 6).** A rule-based baseline (`heuristicSeverity` in `engine.ts`) always runs: a doc that holds a rule constraining the touched node, or defines it, is HIGH; plain references and related-entity paths are MEDIUM; the rest LOW. When an API key is present, an LLM pass overrides it per connection (top 15, cached in `.docnexus/judge-cache/`). Each connection carries `judgedBy: "llm" | "heuristic"`. Any LLM failure keeps the baseline.
15. **A doc reached by several paths keeps its strongest path for display, but rules from every path are merged in.** A plain reference to `Walker.timeslot` becomes HIGH if a rule on it lives in that doc. Found by a test; the first version dropped the rule.
16. **Added a `prd_analyze` MCP tool and `docnexus analyze <file>`** (not in the spec's tool table). The spec's "Analyze a pasted PRD" flow had no MCP/CLI entry point, only the UI. Without an API key it finds entities by scanning for known names; with one it uses the extraction prompt.
17. **Impact traversal never expands through document nodes** (they are hubs and would connect everything). Depth counts steps from the touched node, max 2. Capped at 30 connections per report.
18. **`docnexus setup` edits global editor configs** (Claude Code `~/.claude.json`, Cursor, VS Code, Kiro `~/.kiro/settings/mcp.json`). I did NOT run it. It backs up each file once (`*.docnexus-backup`), refuses to rewrite files that aren't plain JSON, and supports `--dry-run`. The Claude Code hook (`--hook`) is opt-in.
19. **Browser UI is read-only plus Analyze.** `docnexus ui` serves a single page with a hand-rolled canvas force layout (no CDN, no extra dependencies). It binds to 127.0.0.1, rejects non-loopback Host headers and non-JSON POSTs. I checked the first render with headless Chrome only. The Analyze click path, graph dragging and card/node linking are untested in a real browser. NOT built: the editable review-gate panel and indexing progress bars (the CLI `review.json` flow covers review).
20. **No real LLM call has been made.** Tests use a fake provider. The Anthropic/OpenAI request code (`src/llm.ts`) has not been exercised against the real APIs, and the default models (`claude-haiku-4-5`, `gpt-4o-mini`) are unverified. This is the first thing to try with a real key.
21. **Spec items not done:** batching 5-10 docs per request (see 3), sending large entity lists to the merge pass in chunks (a very large folder may exceed the context window), the `prd_reindex` streaming progress (progress is returned at the end instead), and Claude Code `PostToolUse` hook.

## Pivot: the calling agent does the LLM work (supersedes 2-4, 12-14, 16, 20, 21 where they conflict)

You said this is an MCP any agent can run, so the server makes **no LLM calls and needs no API key**. Decisions:

22. **Extraction is done by the agent.** `prd_next_docs` returns pending docs (full text, sha1) plus the extraction instructions and JSON shape. The agent submits results with `prd_submit_extractions`, which validates them (zod), rejects stale sha1s, and caches them by content SHA-1 in `.docnexus/extraction-cache/`.
23. **Entity merging is done by the agent, with human review via the agent.** `prd_entity_candidates` lists every entity; `prd_build_graph` takes `merges`, `deleted_entities` and `role_overrides`. Deterministic merges (case, articles, plurals) are always applied. Agent decisions are stored in `.docnexus/decisions.json` and reused by later builds unless replaced (an empty list clears them). This replaces the review gate and `review.json`.
24. **Severity is judged by the agent.** `prd_impact` / `prd_analyze` return the rule-based baseline severity, each connection's path and rules, a snippet of the connected doc around the touched node, and a `severityGuide`. No server-side judging.
25. **`prd_analyze` takes an optional `extraction`** of the draft from the agent. Without it, it scans for known entity names. A malformed extraction is an error, not a silent fallback.
26. **Indexing tools:** `prd_reindex` (register with `path`, or rescan; `force` clears the cache), `prd_next_docs`, `prd_submit_extractions`, `prd_entity_candidates`, `prd_build_graph`. Queries against a project with no graph return an error that names these steps. A build with unextracted docs still succeeds; those docs appear as document nodes only and are listed in `pendingDocs`.
27. **MCP `instructions`** carry the workflow rule ("run prd_impact before editing a PRD") and the indexing steps, so agents get them at connect time. Writing `AGENTS.md`/`CLAUDE.md` into the PRD folder is now opt-in (`write_context_files` on `prd_build_graph`, default off).
28. **Kept as optional extras, per your note:** the browser UI (`docnexus ui`, now analyze by name scan only), `docnexus setup/uninstall/hook`, and `docnexus tree`. Running `docnexus` with no command starts the MCP server over stdio.
29. **Removed from the CLI:** `docnexus index` and `docnexus analyze` (both needed an LLM). Indexing now happens only through the MCP tools.

### Dead code to delete (I did not delete anything; deletes of untracked files were blocked)
- `src/llm.ts` (provider and retry code, unused; excluded in `tsconfig.json` so it doesn't compile). Remove the `exclude` line when you delete it.
- `commander` is still used by the CLI. `marked`, `ignore`, `graphology`, `zod` and the MCP SDK are all in use.

## Features borrowed from GitNexus (check, export, detect changes, trace)

30. **`prd_check` reads two sources.** Graph-level checks (undefined entity, multiple definitions, unattached rule, undeclared attribute, orphan doc) use the built graph. Per-PRD checks (type conflict, required/optional conflict, constraint variance, unknown rule target) use the extractions that build used, because the graph merges types and constraints and loses which PRD said what. Broken links come from the current files. Levels: broken links are errors; conflicts and undefined entities are warnings; constraint variance, orphans, and unextracted PRDs are info.
31. **Type synonyms are folded before comparing** (`int`/`integer`/`number`, `text`/`string`, `bool`/`boolean`, `timestamp`/`datetime`). `date` and `datetime` stay different on purpose. Missing or `unknown` types never conflict.
32. **Constraint variance is info, not a warning.** "required" vs "required, unique" is usually fine, "30-minute blocks" vs "60-minute blocks" is not, and only the agent can tell. A required-vs-optional clash is reported as its own warning instead.
33. **`docnexus check` exits 1 on any error-level finding** so it can gate CI. Warnings don't fail it.
34. **Exports are deterministic and need no LLM.** Mermaid cardinality isn't extracted, so every relationship is drawn `}o--o{` with a comment saying so. Names that aren't valid Mermaid ids are sanitized and shown through an alias (`User_Profile["User Profile"]`, needs Mermaid 10.5+). I parsed and rendered generated diagrams, edge cases included, with Mermaid 11.17 in headless Chrome.
35. **Generated markdown starts with `<!-- docnexus:generated -->` and the loader skips any file that does**, so a data dictionary saved inside the PRD folder is never indexed as a PRD. The MCP tool only writes under `.docnexus/exports/` (`write: true`); writing anywhere else is the CLI's `--out`, which the user runs.
36. **`prd_detect_changes` compares against the last build, not git.** Each build now saves `.docnexus/baseline.json` (the extraction used for every PRD). The flow is: edit, `prd_reindex`, re-extract, `prd_detect_changes`, review, `prd_build_graph` (which moves the baseline). Older indexes without a baseline fall back to the extraction cache. A git `base_ref` mode (diff a branch against main) is not built; it would need the agent to extract the old versions too.
37. **Change severity:** a removed field or entity that another PRD defines or uses is HIGH for that PRD. Type, constraint, and rule changes use the normal impact baseline. Added fields and rules don't traverse the graph; they notify PRDs that use the owning entity as LOW, or MEDIUM when the new field is required. Relationship changes are listed but not propagated.
38. **Reworded rules are paired, not shown as remove + add,** when the texts are at least 50% similar by word overlap (a bonus if they apply to the same fields). A moved PRD with identical content is reported as `moved`, with no semantic changes.
39. **`prd_trace` walks edges in both directions with weights:** domain edges cost 1, define/reference edges 1.5, PRD links 2. It prefers "Walker relates to Job" over "both appear in the same PRD" but still finds the shared-PRD path when nothing better exists. Default cap 6 hops.
40. **Refactors to existing code** (GitNexus impact was run before each): `buildProject`'s merge logic moved into `resolveModel` so check and change detection apply decisions the same way (LOW risk); `loadFolder` skips generated files (CRITICAL by fan-out, since everything loads through it; covered by the full suite); `attachSnippets`' type constraint was widened, which isn't a behavior change (LOW); `resolveEntry` also matches symlinked paths (LOW), which fixed `docnexus check` failing on macOS temp folders (`/var` vs `/private/var`); `contextBlock` lists the new tools (HIGH by fan-out, text only).
41. **Not done:** the version is still 0.1.2. Merging to main publishes only when the version changes, so bumping it is your call.

## Agents keep the index current on their own

42. **The `AGENTS.md` / `CLAUDE.md` block is written as triggers**, so after the first `docnexus init` you don't run anything by hand: on starting work, check status and index if needed (a fresh clone registers itself with `prd_reindex path=...`); before editing, run `prd_impact` / `prd_analyze`; after any PRD change, refresh, run `prd_detect_changes`, report HIGH, and rebuild. It also says to use `prd_check` before reviews and `prd_export` for dictionaries and ERDs.
43. **The block has no absolute paths**, since these files are usually committed. It names the project and says the folder's own path also works as `project`. It names the npm package so a teammate without the server knows what to install.
44. **Nested PRD folders:** if the PRD folder sits inside a git repo, `init` prints a note that some agents only read `AGENTS.md` at the repo root. Claude Code does load nested `CLAUDE.md` files. I did not make `init` write outside the folder you point it at.
45. **Existing projects get the new text by re-running `docnexus init`**; the block between the `docnexus:start` / `docnexus:end` markers is replaced in place and the rest of the file is untouched.

## Browser UI redesign and `tree` fix

46. **`docnexus tree` now defaults to the current folder**, like `init`, `check` and `export`. It required a path before, so `docnexus tree` alone failed with "missing required argument 'path'".
47. **The UI follows your own style guide** (`minhtran.id.vn/docs/04-style-guide.md`), not the taste-skill's house rules. Your saved notes say skill rules alone gave you plain pages, and the skill is written for marketing sites (hero photographs, one section per screen, a finish gate), not a local tool. From the skill I kept what applies to an app: tokens, a sharp radius for developer tools, real UI instead of mock-ups, quiet hover motion (cards lift 2px, buttons press), and one live detail. Look: black ground, mono labels with orange section numbers, orange only as a signal, dot-matrix numerals, a blueprint grid with corner ticks on the graph, a cursor spotlight on cards, snappy 220 ms transitions.
48. **No web fonts.** The page makes no external requests (a test enforces it), so Geist and Geist Mono are named first in the font stack but fall back to system UI and monospace fonts unless you have them installed. The dot-matrix numerals are drawn as SVG dots instead of using the Doto font.
49. **One accent, so severity uses fill instead of hue:** HIGH is a solid orange chip, MEDIUM an orange outline, LOW a grey outline. Graph node types are told apart by shape (filled circle = entity, small dot = attribute, diamond = rule, square = document), which also works without colour vision.
50. **Index status is the one live detail:** a grey dot when up to date, a pulsing orange dot and "Stale: N docs changed" when PRDs changed since the build.
51. **Checked in real headless Chrome, driving the page over the DevTools protocol:** load, Analyze, node click, card click (selects the node and highlights the card), filter toggles, zoom, `Esc`, the empty-draft error, no horizontal overflow at 390 and 1024 px, reduced-motion layout, and zero console errors. This also covers the Analyze path that earlier releases never exercised in a browser. Not tested: Firefox and Safari, touch gestures on a real phone, and very large graphs (the overview shows at most 300 nodes).
52. **Draft text is never stored in the browser** (no localStorage), since PRDs can be sensitive.

## Version command

53. **`docnexus --version` / `-V` and `docnexus version`.** `--version` is the convention almost every CLI follows, so it prints only the number and works offline. `version` is the friendlier form some tools add (`git version`, `docker version`): it also prints the Node version and asks the npm registry for the latest release. Before this, `docnexus version` fell through to the default `mcp` command, which takes no arguments, and failed with "too many arguments for 'mcp'".
54. **The npm check is opt-out and fail-quiet.** It only runs when you type `docnexus version` (never on startup, never inside the MCP server), has a 4 second timeout, and prints "could not reach the registry" instead of failing. `--offline` skips it. It does not auto-update anything: it prints the commands (`npm i -g @kaishj91/docnexus-mcp@latest`, and `@latest` in the MCP config's npx args).
55. **Lowercase `-v` is not an alias.** Commander allows one short flag per option, and `-V` is its convention. `docnexus -v` reports an unknown option.

## Update command

56. **`docnexus update` runs exactly one command, and only for a global install:** `npm install -g @kaishj91/docnexus-mcp@latest`. It works out how the running copy was installed (global, npx cache, a project's node_modules, a source checkout, or unknown) from the real path of the package and `npm root -g`. Anything other than global gets instructions instead, because running npm elsewhere would not change what the user is running. A linked global install (`npm link`) counts as a source checkout.
57. **It asks before changing anything.** It shows the command and prompts `[y/N]` in a terminal; without a terminal it refuses unless `--yes` is given; `--dry-run` never runs it. It never uses sudo. A failed install returns npm's exit code with a hint about EACCES.
58. **Config hints are read-only.** `update` also looks at the docnexus entry in the Kiro, Claude Code, Cursor and VS Code MCP configs and, if it launches the package through npx without `@latest` (or pinned to a version), prints what to change. It never edits a config.
59. **What I verified about `npx` and `@latest`:** the docnexus entry in your Kiro config runs `npx -y @kaishj91/docnexus-mcp mcp` with no tag. In a throwaway HOME on this machine, with a global 0.1.4 installed, that command ran the global copy and created no npx cache entry, so such an entry follows whichever copy is installed globally. I did not verify what an unpinned entry does when only an old npx-cached copy exists, nor `@latest` against an older copy; for tags, npm documents that it looks the tag up in the registry when it starts, which is why `@latest` is the safer spelling. Registry metadata is cached for a few minutes, so a release can take that long to show up. I also first ran my experiment with an overridden npm cache, which npx ignores (its cache is `~/.npm/_npx`), and a command that would have deleted `$HOME` was blocked before it ran; the experiment was redone with a unique temp folder.

## Automatic releases

60. **Every push to main is checked, and published when it changes the npm package.** `release.yml` now has four jobs: `verify` (CI), `plan` (picks the version), `publish` (npm, trusted publishing), `tag` (git tag and GitHub Release). The file name is unchanged because npm's trusted publisher is bound to it.
61. **Version rules (`scripts/release.mjs`):** if `package.json` is ahead of npm, that version goes out as written (the old hand-bump flow still works). Otherwise, if `src/`, `README.md`, `package.json`, `tsconfig.json` or `LICENSE` changed since the last `v*` tag, the patch version goes up. A breaking commit (`type!:` or a `BREAKING CHANGE:` footer) bumps the minor while the major is 0, and the major from 1.0 on; from 1.0 a `feat` bumps the minor. Before 1.0 features are patches, matching how 0.1.1 to 0.1.5 shipped. Changes to docs, tests, CI, or scripts publish nothing, because the tarball would be identical.
62. **The bot commits the version to main before publishing.** The commit `chore(release): <name> <version> [skip ci]` changes `package.json`, `package-lock.json` and `RELEASE.md`, and the tag points at it, so the tag, the repo and the tarball agree. A push made with the workflow token does not start another run. If the push fails because main moved, nothing is published and the newer push's run releases everything since the last tag. If publishing fails after the commit, the next run sees `package.json` ahead of npm and publishes that version, so both failures repair themselves.
63. **After each automatic release, `git pull` before your next merge.** The bot's commit is on origin/main but not in your local main, so a push from an older local main is rejected.
64. **RELEASE.md entries for automatic releases are generated from commit subjects** (merges and release commits left out). They are shorter than the hand-written ones: no verification list beyond "CI passed". The GitHub Release body is the matching RELEASE.md section, so hand-written entries are used as written.
65. **"Carry the version" is done where GitHub allows it:** the publish job is named `Publish <name>@<version>`, the tag job `Tag v<version>`, the run summary says what was published, and each release gets a GitHub Release titled `v<version>`. The title of the run itself (the `#7` row) is fixed by GitHub before any step runs, so a version worked out during the run cannot appear there. A `workflow_dispatch` input could set it, but that would let anyone with write access start a publish from any branch, so I did not use it.
66. **Permissions are guarded by a test** (`test/release.test.ts`): only the publish job has `id-token: write`, only the plan and tag jobs have `contents: write`, `npm publish` appears once, and the publish job installs with `--ignore-scripts` and does not persist credentials.
67. **CI shows a "Release preview" on branches and pull requests:** what merging would release and why. It never fails CI (`continue-on-error`).
68. **Not tested end to end.** Workflows only run from main, so the first real run is the first merge that changes the package. The version logic is unit-tested and was run against the real repo and scratch clones, `actionlint` passes, and the permissions are guarded, but the push, publish, tag and GitHub Release steps have not run in their new form. Merging this branch itself releases nothing (it changes only CI, scripts, tests and docs); the first release is the next change under `src/`.

## Parked for later

**Link PRD entities to code (GitNexus).** Parked until DocNexus itself has been tested on real PRDs. Planned shape, agent-driven like extraction, so DocNexus never reads GitNexus's database:
- `prd_link_candidates`: entities and fields not yet linked to code. The agent searches GitNexus (`query`, `context`) for each.
- `prd_link_code`: store the links the agent confirms (entity or field -> repo + symbol), kept across rebuilds.
- `prd_impact` and `prd_detect_changes` include the linked symbols, so the agent can run GitNexus `impact` on them.
- Optional reverse lookup: which PRDs a piece of code implements.

Open question before building: how PRD folders pair with code repos. Three cases to support: PRDs inside the code repo (auto-detect), PRDs in a separate folder or repo (one-time setting), and one PRD folder covering several repos (map by the `web-app` / `mobile-app` platform folders).

Other ideas from the GitNexus comparison, not scheduled: user flows as ordered steps (from GitNexus processes), feature-area clusters (from Leiden clusters), `prd_rename` with preview (from `rename`), and a git `base_ref` mode for `prd_detect_changes`.

## How to try it
```
npm install && npm run build
node dist/cli.js tree <prd-folder>        # which files would be indexed
```
Point any MCP client at `node /abs/path/dist/cli.js` (stdio), or run `node dist/cli.js setup --dry-run` to see what it would write into your editor configs. Then ask the agent to index the folder; it follows the instructions the server sends at connect time.
Tests: `npm test` (66 passing).
