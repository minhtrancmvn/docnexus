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

## How to try it
```
npm install && npm run build
node dist/cli.js tree <prd-folder>        # which files would be indexed
```
Point any MCP client at `node /abs/path/dist/cli.js` (stdio), or run `node dist/cli.js setup --dry-run` to see what it would write into your editor configs. Then ask the agent to index the folder; it follows the instructions the server sends at connect time.
Tests: `npm test` (42 passing). Nothing is committed.
