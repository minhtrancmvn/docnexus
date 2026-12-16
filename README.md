# PRD Analyzer

A tool that builds an **entity-relationship knowledge graph** from a folder of markdown Product Requirements Documents (PRDs), then traverses that graph to surface connected features, shared definitions, and affected flows when you analyze a new or modified PRD.

Inspired by [GitNexus](https://github.com/)'s knowledge graph for code — but instead of functions and call chains, the graph maps **domain entities, their attributes, business rules, and the relationships between them**. The graph is the primary intelligence layer; text search is a fallback for recall.

**It is just an MCP server.** Any MCP client (Claude Code, Cursor, VS Code, Kiro, ...) can run it, and the connected agent does the LLM work, so there are no API keys. The browser UI is an **optional** companion for visually inspecting the graph. Both share the same on-disk graph cache.

## Install

Needs Node.js 22.12 or later.

```
npx -y @kaishj91/docnexus-mcp setup --dry-run    # preview the editor config changes
npx -y @kaishj91/docnexus-mcp setup              # add the MCP server to every detected editor
npx -y @kaishj91/docnexus-mcp init path/to/prds  # register a PRD folder and print what to ask your agent
```

`setup` adds the server to the Claude Code, Cursor, VS Code and Kiro configs it finds and backs each file up once. To add it by hand, use this entry (VS Code keeps it under `servers` instead of `mcpServers`):

```json
{
  "mcpServers": {
    "docnexus": { "command": "npx", "args": ["-y", "@kaishj91/docnexus-mcp", "mcp"] }
  }
}
```

Editors pick up new releases on their next start. Claude Code on native Windows needs `cmd /c` in front of `npx`. After `npm install -g @kaishj91/docnexus-mcp`, the same commands are `docnexus setup`, `docnexus init`, and so on.

## Why

When you change a PRD, the hard question isn't "what does this doc say" — it's "what *else* does this touch?" Change `Walker.timeslot` from 30-minute to 60-minute blocks, and somewhere a scheduling rule assumes 30-minute granularity. PRD Analyzer finds that connection for you and flags how hard the change is likely to hit it.

## How it works

DocNexus is an MCP server. It makes no LLM calls and needs no API key: the agent connected to it does the reading and judging, and the server stores and traverses the graph.

1. **Register** a folder of markdown PRDs: `docnexus init <folder>` from a terminal, or `prd_reindex path=...` from the agent. The server lists which docs need extracting. Repository files (`README.md`, `CHANGELOG.md`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `SECURITY.md`, `LICENSE.md`), agent files (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`) and hidden folders are skipped by default. `.gitignore` and `.docnexusignore` apply on top, and a negation such as `!README.md` brings one back.
2. **Extract** — the agent calls `prd_next_docs`, reads each doc, and submits entities, attributes, rules, and relationships with `prd_submit_extractions`. Results are cached by content hash, so after PRDs change only the changed docs are pending.
3. **Resolve** — `prd_entity_candidates` lists every entity. The agent decides which names are the same concept and builds with `prd_build_graph`. Its merge and delete decisions are saved and reused on rebuilds.
4. **Analyze** — `prd_impact entity_name=Walker.timeslot` (or `prd_analyze` for a whole draft) traverses the graph up to depth 2 and returns connected docs with the connection path, a baseline severity, and a snippet of each doc.
5. **Judge** — the agent refines each connection's LOW / MEDIUM / HIGH rating from the path, rules, and snippet. Advisory only: you make the final call.

## The domain graph

**Node types:** Entity (`User`, `Walker`, `Job`), Attribute (`User.email`, `Job.status`), Rule (business constraints, validation logic), Document (each markdown PRD).

**Edge types:** `HAS_ATTRIBUTE`, `RELATES_TO`, `CONSTRAINED_BY`, `DEFINES`, `REFERENCES`, `LINKS_TO`.

The key distinction powering impact analysis: **`DEFINES`** means a doc is the source of truth for an entity; **`REFERENCES`** means it depends on one. Changing a definition ripples to all references.

## Context panel

Results group into four sections, ordered by connection strength:

| Section | Source |
|---|---|
| **Directly Referenced** | Explicit markdown links in the pasted PRD (deterministic) |
| **Entity Connections** | Docs sharing entities, found via graph traversal — the primary value |
| **Shared Definitions** | Definition/spec docs that define entities your PRD touches |
| **Weakly Related** | TF-IDF text-similarity fallback for connections the graph missed |

Each result card shows a connection path (*why* the doc surfaced), a color-coded severity badge with rationale, shared-entity tags, and a relevant snippet.

## MCP server

Run `npx -y @kaishj91/docnexus-mcp` (stdio), or `node dist/cli.js` from a source checkout. The server sends the workflow to the agent as MCP `instructions` when it connects. One server serves many projects (`~/.docnexus/registry.json`); every tool takes an optional `project`.

| Tool | What it does |
|---|---|
| `prd_list_projects` | Registered projects, counts, built / stale flags |
| `prd_reindex` | Register a folder (`path`) or rescan it; reports docs still pending extraction |
| `prd_next_docs` | Pending docs with full text, plus the extraction instructions and JSON shape |
| `prd_submit_extractions` | Submit and validate the agent's extractions |
| `prd_entity_candidates` | Entities found so far, for deciding merges |
| `prd_build_graph` | Build the graph with the agent's merges, deletions, and role overrides |
| `prd_query` | Search entities, rules, and docs; includes TF-IDF weakly related docs |
| `prd_context` | 360° view of one entity, attribute, rule, or doc |
| `prd_impact` | Blast radius for an entity or attribute, with paths, baseline severity, snippets |
| `prd_analyze` | Run a whole draft PRD through the graph (four sections) |
| `prd_detect_changes` | After editing PRDs and re-extracting them: per-PRD semantic diff (fields, types, constraints, rules, relationships) and which other PRDs each change hits |
| `prd_check` | Consistency problems: undefined or doubly defined entities, type and required/optional conflicts, differing constraints, rules pointing at nothing, broken links, orphan PRDs |
| `prd_trace` | Shortest connection between two entities, attributes, rules, or PRDs |
| `prd_export` | Data dictionary (markdown) or Mermaid ER diagram, for all entities or a subset |
| `prd_index_status` | Counts, pending docs, and whether PRDs changed since the build |

Resources: `docnexus://projects`, `docnexus://project/{name}/context`, `.../entities`, `.../graph`.

Optional extras: `docnexus init [folder]` (registers a PRD folder and writes a DocNexus block into its `AGENTS.md` and `CLAUDE.md` that tells agents when to act on their own: index the folder if it isn't built, run `prd_impact` before editing a PRD, and refresh the index and run `prd_detect_changes` after any PRD changes. Re-running it updates the block in place; `--skip-context-files` leaves those files alone), `docnexus ui` (browser graph view, draft analysis and an interactive ER diagram tab on localhost; the diagram can be searched, focused on one entity and its neighbors, shown with fields, and downloaded as PNG or Mermaid), `docnexus setup` (writes the MCP entry into detected editor configs; `--dry-run` first), `docnexus --version` (just the version, instant and offline), `docnexus version` (also checks npm for a newer release and prints how to update; `--offline` skips the check, `--json` for scripts), `docnexus update` (updates a global install with `npm install -g @kaishj91/docnexus-mcp@latest` after asking; `--yes` skips the question, `--dry-run` only shows the command; any other kind of install gets instructions instead), `docnexus tree [folder]`, `docnexus check [folder]` (the `prd_check` findings; exits 1 on errors, so it works in CI), `docnexus export [folder] --out <dir>` (writes `data-dictionary.md`, `erd.mmd` and `erd.md`; generated files are marked so they are never indexed as PRDs). Without a global install, run them as `npx -y @kaishj91/docnexus-mcp <command>`.

## Tech stack

| Layer | Choice |
|---|---|
| Framework | React or vanilla JS |
| Markdown parsing | `marked` or `remark` |
| LLM extraction and judging | None in the server: the connected agent does it |
| Graph | `graphology` (in-memory) |
| Graph viz | Sigma.js (WebGL) or D3 force layout |
| Text fallback | Custom TF-IDF |
| Folder access | File System Access API + ZIP fallback |
| Cache | On-disk JSON file (`.docnexus/graph.json`), canonical; browser mirrors to IndexedDB |
| MCP server | Node.js (TypeScript), stdio transport |

## Status

Implemented and tested with a scripted agent (88 tests). Not yet tried with a real agent against a real PRD folder. See [DECISIONS.md](DECISIONS.md) for what was decided and what is left. The original design is in [build-specs.md](build-specs.md); where it mentions server-side LLM calls, a review gate, or an indexing CLI, the agent-driven design above replaces it.

To run from source:

```
npm install && npm run build
node dist/cli.js            # MCP server over stdio
node dist/cli.js ui         # optional browser companion
```

## Non-goals (v1)

- No live-updating editor — analyze on demand is enough.
- No hosted backend — the graph is a local on-disk JSON file; the indexer and MCP server run locally.
