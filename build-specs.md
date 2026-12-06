# Build Spec v2 — PRD Analyzer

> **Superseded in part.** The server now makes no LLM calls: the connected agent extracts entities, decides merges, and judges severity. Sections III.2 (API keys, retry), III.5 (review gate), III.8 (prompt, now returned by `prd_next_docs`), IV step 7 (severity LLM) and the `docnexus index` CLI no longer apply as written. See README.md and DECISIONS.md (items 22-29).

## Build Prompt

A tool that builds an entity-relationship graph from a folder of markdown PRDs, then traverses that graph to surface connected features, shared definitions, and affected flows when you analyze a new or modified PRD. Inspired by GitNexus's knowledge graph for code — but instead of functions and call chains, the graph maps domain entities, their attributes, business rules, and the relationships between them. The graph is the primary intelligence layer; text search is a fallback for recall.

**Primary surface is the MCP server.** The graph is built by a headless indexer (CLI) and queried through MCP tools from Claude Code, VS Code agents, or any MCP client — no browser required. The browser UI is an **optional** companion: a visual way to inspect the graph, run the review gate interactively, and read impact reports. Both surfaces consume the same on-disk graph cache, so they stay in sync.

---

## I. What You're Building

### 1. Core loop

A headless indexer parses every doc in a folder, uses an LLM to extract entities and relationships, and builds a domain knowledge graph cached to disk. Then you query it: ask `prd_impact entity_name=Walker.timeslot` from Claude Code (or analyze a draft PRD), and the tool extracts entities from the query, finds them in the graph, traverses their connections, and returns a structured impact report with conflict-severity judgments.

The optional browser UI offers a three-pane layout: left pane is the input area, center pane is the context panel with results, right pane is an interactive graph visualization showing the entity neighborhood.

### 2. Context panel

Four sections, ordered by connection strength:

- **Directly Referenced** — docs the pasted PRD explicitly links to. Deterministic, parsed from markdown.
- **Entity Connections** — docs that share entities with the pasted PRD, found via graph traversal. Shows the connection path: `Your PRD modifies User.email → User.email is REQUIRED_BY Notification Preferences (PRD-042) → User.email is VALIDATED_AT Signup Flow (PRD-018)`. This is the primary value.
- **Shared Definitions** — definition/spec docs that define entities your PRD touches. Shows the current field list, constraints, and which other PRDs reference the same definition.
- **Weakly Related** — docs found via text similarity (TF-IDF fallback) that didn't surface through the graph. A safety net for connections the LLM extraction missed.

### 3. Non-goals for v1

- No live-updating editor — query + analyze on demand is enough.
- No hosted backend — the indexer and MCP server run locally, the graph cached as a JSON file on disk.

---

## II. The Domain Graph

### 1. Node types

Four kinds of nodes in the graph:

| Node Type | Examples | Extracted From |
|-----------|----------|----------------|
| **Entity** | User, Walker, Job, Booking, Payment, Review, Notification | LLM extraction from PRD content — the core domain objects |
| **Attribute** | User.email, User.first_name, Job.status, Walker.kyc_status | LLM extraction — fields, properties, and data points of entities |
| **Rule** | "Email is required for notifications," "Walker must complete KYC before accepting jobs" | LLM extraction — business rules, constraints, validation logic, preconditions |
| **Document** | 01-app-init.md, 02.01-sign-in-as-a-walker.md | File system — each markdown PRD is a document node |

### 2. Edge types

Relationships between nodes:

| Edge | From → To | Meaning |
|------|-----------|---------|
| **HAS_ATTRIBUTE** | Entity → Attribute | User HAS email, Job HAS status |
| **RELATES_TO** | Entity → Entity | Walker RELATES_TO Job (walker completes jobs), User RELATES_TO Notification |
| **CONSTRAINED_BY** | Entity or Attribute → Rule | User.email CONSTRAINED_BY "required for notifications" |
| **DEFINES** | Document → Entity/Attribute/Rule | PRD-042 DEFINES the notification preferences feature |
| **REFERENCES** | Document → Entity/Attribute | PRD-018 REFERENCES User.email (uses it, doesn't define it) |
| **LINKS_TO** | Document → Document | Explicit markdown link between docs |

The key distinction: **DEFINES** means the doc is the source of truth for that entity/attribute. **REFERENCES** means it depends on or uses it. This matters for impact analysis — changing a definition affects all references.

### 3. Document metadata

Each document node carries structural metadata from the file system:

- **id** — relative file path
- **title** — from first heading or cleaned filename
- **platform** — `web-app`, `mobile-app`, or `shared` (inferred from path)
- **featureArea** — `authentication`, `users`, `transactions`, etc. (inferred from path)
- **docType** — `specification`, `definition`, or `flow` (inferred by LLM: does this doc define entities, or describe a user flow?)

---

## III. Indexing Pipeline

### 1. Parse markdown

Use a markdown parser (`marked` or `remark`) to extract structure:

- Heading hierarchy → sections array
- Internal links → LINKS_TO edges between documents
- Tables and field lists → hints for the LLM extraction step
- Image paths → stored for display alongside results

### 2. LLM entity extraction

For each parsed doc, send its content to an LLM with a structured extraction prompt. The prompt asks the LLM to return JSON with:

```json
{
  "docType": "specification" | "definition" | "flow",
  "entities": [
    {
      "name": "User",
      "role": "defines" | "references",
      "attributes": [
        { "name": "email", "type": "string",
          "constraints": ["required", "unique"] }
      ]
    }
  ],
  "relationships": [
    { "from": "Walker", "to": "Job",
      "type": "RELATES_TO",
      "description": "Walker completes jobs" }
  ],
  "rules": [
    { "description": "Email required for notification preferences",
      "applies_to": ["User.email", "Notification"] }
  ]
}
```

Use `gpt-4o-mini` or equivalent — cheap enough to run on 500 docs (roughly $1-2 total). Batch docs in groups of 5-10 per request to reduce latency. Include a few-shot example in the prompt with domain-specific examples drawn from the loaded folder.

**API key source.** The key is inherited from the environment so the headless indexer and MCP server work with no browser and no extra config. The indexer detects which provider is available and selects the matching model:

- `ANTHROPIC_API_KEY` → use a Claude model (e.g. `claude-haiku-4-5` for cheap, high-volume extraction).
- `OPENAI_API_KEY` → use an OpenAI model (e.g. `gpt-4o-mini`).
- If both are set, prefer `ANTHROPIC_API_KEY` unless overridden by config or `--provider openai`.
- If neither is set, fail fast with an actionable error naming both env vars.

A `.docnexus/config.json` `provider`/`model` field, the `--provider`/`--model` CLI flags, and the optional browser UI's collapsible key input each override the auto-detected default (CLI flag > config > env detection).

**Failure handling.** At 500 docs, invalid JSON, rate limits, and timeouts are expected, not exceptional. The extractor must:

- **Validate** each response against the extraction JSON schema. On a malformed response, retry once with a "return valid JSON only" reminder appended.
- **Retry with exponential backoff** on rate-limit (429) and transient network/timeout errors — e.g. 3 attempts at 1s / 2s / 4s, jittered.
- **Fail per-doc, not per-run.** If a doc still fails after retries, skip it, record it in an `extraction-errors` list (path + error), and continue. A handful of bad docs must never abort the whole index. The error list is surfaced at the end of indexing and in `prd_index_status`.

### 3. Incremental indexing + per-doc extraction cache

Re-extracting all 500 docs because one changed costs real money and minutes of latency every reindex. Each doc's extraction is cached keyed by a SHA-1 of its content.

- After extracting a doc, store its raw extraction JSON in `.docnexus/extraction-cache/<sha1>.json`, keyed by the SHA-1 of the doc's markdown content.
- On reindex, hash each doc first. If the hash hits the cache, reuse the stored extraction — **no LLM call**. Only changed and new docs are re-extracted; deleted docs drop out.
- This also stabilizes the graph against LLM nondeterminism: unchanged docs never re-extract, so their nodes/edges are byte-identical between runs. Only the docs you actually touched can shift.
- Entity resolution (§4) and graph assembly (§6) still run over the full merged set each reindex — resolution is cheap and must see the whole picture — but the expensive per-doc LLM extraction is skipped for cache hits.
- `prd_reindex --force` bypasses the cache and re-extracts everything (use when you change the extraction prompt or model).

### 4. Entity resolution

Different PRDs will refer to the same entity with different names. After extraction, run a merge pass:

- Normalize entity names: lowercase, singular form, strip articles ("the user profile" → "user profile" → "user_profile").
- Merge aliases: if two docs extract "User" and "User Profile" and both define `email` and `first_name`, merge into one entity node with both names as aliases.
- Use a second LLM call on the full entity list to resolve ambiguities: "Are 'Walker' and 'Service Provider' the same entity?" Return a merge map.
- Deduplicate attributes across entities — `User.email` from PRD-018 and `User.email` from PRD-042 become one attribute node with two document edges.

### 5. Extraction review gate

Entity resolution auto-merges entities based on an LLM merge map. A wrong merge ("Walker" = "Service Provider" when they're distinct) silently poisons the graph and every downstream impact analysis. The review gate surfaces the extracted model before it's committed to the graph, so the user can catch bad extractions and merges.

The gate is configurable via a **Review mode** setting (top bar settings, see UI spec). Three modes:

| Mode | Behavior | When to use |
|------|----------|-------------|
| **After extraction** (default) | Pause after extraction + resolution. Show the full extracted model — entity list, attributes, relationships, rules, and the proposed merges — for review. In the browser UI this is an editable review panel; in the headless CLI it's an interactive prompt (or a written-out `review.json` you edit then re-run with `--approve`). Nothing is written to the graph until approved. | First index of a folder, or when extraction quality is unknown. |
| **Merges only** | Run automatically, but pause only on ambiguous merge decisions from the second LLM call (e.g. "Are 'Walker' and 'Service Provider' the same?"). User confirms or rejects each proposed merge; everything else proceeds untouched. | Re-indexing a folder you've vetted before, where only new merges are risky. |
| **Off** | Fully automatic. No gate — trust the LLM end-to-end and build the graph immediately. | Trusted folders, CI/headless runs, or the MCP reindex path. |

Review panel actions:

- Approve/reject each proposed merge individually.
- Edit an entity's role (DEFINES ↔ REFERENCES), rename it, or split a wrongly-merged entity back apart.
- Delete a hallucinated entity, attribute, relationship, or rule.
- **Approve & build** commits the reviewed model to the graph.

The setting persists in config (browser: localStorage; CLI: `.docnexus/config.json` or `--review` flag) and defaults to **After extraction**. The MCP `prd_reindex` tool always runs in **Off** mode since it has no interactive surface.

### 6. Build graph

Assemble all nodes and edges into an in-memory graph.

- Use a lightweight graph library (`graphology`) or a simple adjacency list.
- Store the full graph as `.docnexus/graph.json` at the indexed folder's root. This file is the **canonical cache**: the headless indexer writes it, the MCP server reads it, and the browser UI loads it (mirroring a copy into IndexedDB for fast in-browser reload).
- Build a secondary TF-IDF index across all doc content as a text-search fallback (stored alongside, in `.docnexus/tfidf.json`).

**Per-folder storage layout.** Everything for one indexed folder lives under `.docnexus/` at its root (gitignore it):

```text
<folder-root>/.docnexus/
  graph.json          # canonical graph cache (nodes, edges, metadata)
  tfidf.json          # TF-IDF text-search index
  extraction-cache/   # per-doc extraction JSON, keyed by content SHA-1
  config.json         # review mode, model override, etc.
  meta.json           # schemaVersion, folderHash, indexedAt, doc/entity/edge counts, extraction-errors
```

**Schema version.** `graph.json` and `meta.json` carry a `schemaVersion`. If the indexer or MCP server loads a cache whose `schemaVersion` doesn't match the running build, it's treated as stale and rejected — the MCP server reports it via `prd_index_status`, the indexer forces a full rebuild. This prevents a shape change from silently corrupting queries against an old cache.

**Folder hash.** `meta.json` stores a `folderHash` — a hash over the set of indexed doc paths + their content SHA-1s. It is the staleness signal (see §III.7) and the cache-invalidation key.

**Atomic, single-writer writes.** The graph file must never be observed half-written by a concurrently-reading MCP server, and two indexers must not race. Writes go to `.docnexus/graph.json.tmp` then `rename()` into place (atomic on POSIX). A `.docnexus/index.lock` file guards the write: the indexer acquires it before writing and releases it after; a second indexer that finds a live lock exits with an actionable error rather than corrupting the cache.

### 7. Staleness detection

The MCP server loads `graph.json` once at startup and serves queries from memory — so it needs a way to know the underlying PRDs changed on disk since indexing.

- On `prd_index_status` (and lazily before serving a query), recompute the folder hash over the current `.md` files and compare to the stored `folderHash` in `meta.json`.
- If they differ, the index is **stale**: every tool response includes a `stale: true` hint with the count of changed/added/removed docs, nudging the agent to run `prd_reindex`.
- A `schemaVersion` mismatch is also surfaced as stale (with `reason: "schema"`), forcing a rebuild rather than a refresh.
- Staleness is a hint, not a hard block — the agent can still query the (slightly outdated) graph and decide whether to reindex first.

### 8. LLM extraction prompt

Use this system prompt for the extraction step:

```text
You are analyzing a Product Requirements Document
(PRD). Extract the structured domain model from
this document.

For each entity mentioned:
- Identify whether this doc DEFINES it (source of
  truth for its structure) or REFERENCES it (uses
  it but defines it elsewhere).
- Extract its attributes with types and constraints.

For relationships:
- Only extract relationships explicitly stated or
  strongly implied by the doc.
- Use verb phrases: "Walker COMPLETES Job",
  "User RECEIVES Notification".

For business rules:
- Extract constraints, preconditions, validation
  rules, and behavioral requirements.
- Link each rule to the entities/attributes it
  applies to.

Return valid JSON matching the schema provided.
Do not invent entities or relationships not
supported by the document text.
```

---

## IV. Query Flow (Analyze)

When **Analyze** is clicked, run these steps on the pasted PRD:

- **Step 1 — Extract from draft:** Send the pasted PRD through the same LLM extraction prompt. Get its entities, attributes, relationships, and rules.
- **Step 2 — Match to graph:** For each extracted entity/attribute, find its node in the graph (fuzzy match on name + aliases). This is the set of "touched nodes."
- **Step 3 — Traverse connections:** From each touched node, traverse outgoing and incoming edges up to depth 2. Collect all connected documents, with the connection path. Score by: (a) edge distance (depth 1 = high, depth 2 = medium), (b) edge type (CONSTRAINED_BY and DEFINES edges are highest priority), (c) folder proximity boost.
- **Step 4 — Resolve explicit links:** Parse markdown links in the pasted text, match against indexed docs.
- **Step 5 — Text fallback:** Run TF-IDF similarity on the pasted text against all indexed docs. Remove any docs already found in steps 3-4. Return top 5 as "Weakly Related."
- **Step 6 — Assemble results:** Deduplicate, group into the four context panel sections, and render.
- **Step 7 — Judge conflict severity:** For each surfaced connection, use a lightweight LLM call to assess the likely impact. Returns a severity level and a one-line rationale. The judgment is advisory — the user makes the final call.

### Conflict severity assessment

After the graph traversal finds connected docs, the tool runs a final LLM pass to judge how hard the proposed change will hit each connection. This is not a binary "will break / won't break" — it's a prioritization signal so the user knows where to look first.

Severity levels:

| Level | Meaning | Example |
|-------|---------|---------|
| **LOW** | No conflict expected, or the change is purely additive. | Adding a new "walker profile photo" field to Walker — it doesn't touch existing attributes, and no rules constrain it yet. |
| **MEDIUM** | Related docs exist but the change is compatible with current functionality. | Updating Walker.timeslot formatting — job scheduling references timeslots but the scheduling logic doesn't depend on the format, only the values. |
| **HIGH** | The change touches constraints, definitions, or validation rules in connected docs that may need updating. | Changing Walker.timeslot from 30-min blocks to 60-min blocks — job scheduling assumes 30-min granularity, and the "timeslots must not overlap" rule needs review. |

The judgment prompt receives:

- The pasted PRD text (or a summary)
- The connection path for a surfaced doc
- The relevant section/entity/rule content from that doc
- The edge types on the path (CONSTRAINED_BY edges → weight toward HIGH)

It returns:

```json
{
  "severity": "LOW" | "MEDIUM" | "HIGH",
  "rationale": "Timeslot format change doesn't affect scheduling logic which only reads start/end values, not the block granularity."
}
```

Severity is displayed as a color-coded badge (green/yellow/red) on each result card, with the rationale in a tooltip. Cards are sorted by severity within each section.

### Connection path display

The key differentiator: show **why** each doc surfaced, as a traversal path.

```text
Your PRD modifies: User.email
  ↓ CONSTRAINED_BY
  Rule: "Email required for notification preferences"
  ↓ APPLIES_TO
  Entity: Notification
  ↓ DEFINED_IN
  📄 PRD-042: Notification Preferences
     mobile-app / notifications
```

This lets the user see the reasoning chain, not just "here's a related doc." They can immediately judge whether the connection is relevant.

---

## V. UI Specification

### 1. Layout

Single page, three-pane.

- **Top bar:** App name, "Load Repo" button, index status (`247 docs → 89 entities → 312 relationships`), API key input (collapsible), Settings (gear icon), "Re-index" button.
- **Settings panel** (gear icon, collapsible): "Review mode" selector — After extraction (default) / Merges only / Off (see Indexing Pipeline §5). Controls whether indexing pauses for the extraction review gate. Persisted in localStorage.
- **Left pane (30%):** Textarea for pasting PRD. Below: optional path input ("Where will this PRD live?") and "Analyze" button.
- **Center pane (40%):** Context panel — four collapsible sections with result cards.
- **Right pane (30%):** Interactive graph visualization (using D3.js force layout or Sigma.js). Shows the entity neighborhood of the pasted PRD — the touched nodes, their connections, and the connected documents. Clicking a node in the graph highlights its result card in the center pane.

### 2. Result cards

Each result card shows:

- **Title** — doc title, clickable to expand full content
- **Severity badge** — color-coded: green (LOW), yellow (MEDIUM), red (HIGH). Shows rationale on hover.
- **Path breadcrumb** — `mobile-app / authentication`
- **Connection path** — the graph traversal that found this doc (e.g. `via User.email → Notification Preferences`)
- **Shared entities** — pills/tags showing which entities overlap between this doc and the pasted PRD
- **Relevant snippet** — the section of the doc most relevant to the connection
- **Platform badge** — Web / Mobile / Shared

### 3. Graph visualization

- Color-code by node type: entities (blue), attributes (teal), rules (amber), documents (gray).
- Edge thickness by type: DEFINES thick, REFERENCES medium, RELATES_TO thin.
- Highlight the "touched" nodes (from the pasted PRD) in a contrasting color.
- Hovering a node shows a tooltip with its details. Clicking a document node scrolls the center pane to its result card.
- Zoom and pan. Filter toggles for node types.

---

## VI. MCP Server

The MCP (Model Context Protocol) server is the primary surface. It lets Claude Code, VS Code agents, and other MCP clients query the PRD domain graph directly — the same way GitNexus exposes query/context/impact tools for code, this exposes them for product requirements.

The browser UI is optional — the MCP server and headless indexer work standalone. The UI is a visual companion for inspecting the graph and running the review gate interactively; everything it does is also reachable from the CLI and MCP tools.

### Multi-project registry

One MCP server serves many indexed folders. Each `docnexus index <path>` writes the graph into that folder's `.docnexus/` and registers a pointer in a global registry at `~/.docnexus/registry.json` (path, project name, indexedAt, folderHash). At startup the MCP server reads the registry and can serve any registered project; graphs are loaded lazily on first query and evicted after an idle timeout. This mirrors GitNexus's registry model.

Because the server is multi-project, **every tool takes a `project` parameter** (the registered name or path). When only one project is registered, `project` is optional and defaults to it; with multiple, it's required.

### MCP Tools

| Tool | Parameters | What it does |
|------|------------|--------------|
| `prd_list_projects` | (no params) | List all registered PRD projects: name, path, doc/entity/edge counts, indexedAt, stale flag. Read this first when multiple projects exist. |
| `prd_query` | `query`, `project?`, `limit=5` | Search the domain graph for entities, rules, and docs matching a natural-language query. Returns ranked results with connection paths. |
| `prd_context` | `name`, `project?`, `file_path?` | 360-degree view of a single entity, attribute, or rule. Shows incoming/outgoing edges, which docs define and reference it, and its connected entities. |
| `prd_impact` | `entity_name`, `project?` | Given an entity or attribute name, compute blast radius: traverse edges up to depth 2 and return all connected docs, grouped by impact strength. Includes conflict severity judgments. |
| `prd_index_status` | `project?` | Return current index status: doc count, entity count, relationship count, last indexed timestamp, folder hash, and a `stale` flag (see Indexing Pipeline §7). |
| `prd_reindex` | `project?` | Trigger a re-index of the project's folder (incremental by default; `force=true` bypasses the extraction cache). Runs in **Off** review mode. Returns progress updates. |

When only one project is registered the `project` param is optional on every tool; with multiple registered, it is required and an omitted `project` returns the `prd_list_projects` candidate list rather than guessing.

### MCP Resources

Read-first resources give an agent cheap orientation context before it spends a tool call — the same pattern as GitNexus's `gitnexus://repo/{name}/context`.

| Resource URI | Purpose |
|--------------|---------|
| `docnexus://projects` | List all registered projects (read this first) |
| `docnexus://project/{name}/context` | Project overview: doc/entity/edge counts, docTypes, staleness, available tools |
| `docnexus://project/{name}/entities` | Full entity list with aliases and attribute counts |
| `docnexus://project/{name}/graph` | The raw graph (nodes + edges) for a client that wants to render or traverse it itself |

### MCP Server Architecture

The MCP server wraps the same graph engine the headless indexer and browser UI use. It reads the global registry (`~/.docnexus/registry.json`) and loads each project's canonical cache (`<folder>/.docnexus/graph.json`) lazily on first query.

- **For the MCP server:** the graph engine runs as a local Node.js process with stdio transport, reading the on-disk graph cache for the requested project.
- **For the browser tool:** the same graph engine runs client-side, loading a project's `graph.json` (via the File System Access API) and optionally mirroring it into IndexedDB for fast reload.

Indexing happens once per project (through the headless indexer or the browser UI), and the CLI, MCP server, and UI all consume the same on-disk graph. The per-project `folderHash` is the staleness + cache-invalidation key.

Example usage from Claude Code:

```text
> mcp__docnexus__impact entity_name=Walker.timeslot project=prd-docs
→ Returns: HIGH severity — 3 docs affected, 2 rules need review
```

---

## VII. Tech Stack

| Layer | Choice | Why |
|-------|--------|-----|
| Headless indexer | Node.js (TypeScript) CLI | Builds the graph without a browser; primary indexing path |
| MCP server | Node.js (TypeScript), stdio transport | Primary query surface; matching GitNexus; thin wrapper around graph engine |
| Graph library | `graphology` (in-memory graph) | Same lib GitNexus uses; fast traversal, clustering |
| Markdown parsing | `marked` or `remark` | Extract AST, headings, links |
| LLM extraction | OpenAI (`gpt-4o-mini`) or Claude (`claude-haiku`); key from `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` | Structured JSON output, cheap at scale; inherit whichever key the environment already has |
| Canonical cache | JSON file on disk (`<folder>/.docnexus/graph.json`) | Readable by Node (CLI + MCP) and the browser; the single source of truth |
| Project registry | `~/.docnexus/registry.json` | One MCP server serves many indexed folders; lazy-load per project |
| Text fallback | Custom TF-IDF | Lightweight, no dependency needed at this scale |
| Browser framework (optional UI) | React or vanilla JS | Three-pane layout benefits from component structure |
| Graph viz (optional UI) | Sigma.js (WebGL) or D3 force layout | Sigma handles larger graphs; D3 simpler for v1 |
| Folder access (optional UI) | File System Access API + ZIP fallback | Chrome-native folder picker; mirrors JSON cache into IndexedDB for fast reload |

---

## VIII. Folder Structure Awareness (Document Metadata)

Repo-specific config — filesystem layout feeds Document node metadata and graph scoring modifiers, not text matching.

The tool should understand this folder layout:

```text
<repo-root>/
  business-requirements/
    01-specifications/
      01-web-app/
        03-feature-area-a/
        04-feature-area-b/
        05-feature-area-c/
      02-mobile-app/
        01-feature-area-x/
          01-flow-init.md
          02.01-flow-variant-a.md
          03.01-flow-variant-b.md
```

- Infer platform from `01-web-app` / `02-mobile-app`.
- Infer featureArea from the next folder level.
- Strip numeric prefixes for display.
- Group files sharing a numeric prefix stem as variants of the same flow.
- Only index `.md` files. Track sibling images for display.
- Use folder distance as a graph edge weight modifier: docs in the same feature area get connection scores boosted 1.2×.

---

## IX. Ignore Rules (`.docnexusignore`)

Not every `.md` file in a folder belongs in the graph — drafts, templates, archived PRDs, and READMEs would pollute extraction and waste LLM calls. A `.docnexusignore` at the indexed folder's root lists glob patterns to exclude, using the same syntax as `.gitignore`.

- The indexer reads `.docnexusignore` during folder loading (§XII Build Order, Step 1) and skips any matching file before parsing or extraction.
- `.gitignore` is **also** honored by default, so files already git-ignored aren't indexed. `.docnexusignore` adds PRD-specific exclusions on top.
- The ignore set feeds into the `folderHash` (only indexed paths count), so changing `.docnexusignore` invalidates the cache and triggers a reindex.

```text
# .docnexusignore
**/_drafts/**
**/templates/**
*.archive.md
README.md
```

---

## X. AI Context File Generation

A great MCP server is useless if the agent never calls it. GitNexus writes `AGENTS.md` / `CLAUDE.md` into each indexed repo so the agent knows the tools exist and *when* to reach for them. DocNexus does the same for PRD work.

On `docnexus index`, generate (or update a managed block within) `AGENTS.md` and `CLAUDE.md` at the indexed folder's root. The generated block:

- Names the MCP tools (`prd_impact`, `prd_query`, `prd_context`, …) and the project name to pass.
- States the **workflow rule**: before editing or adding a PRD, run `prd_impact` on the entities it touches and review HIGH-severity connections.
- Points at the read-first resources (`docnexus://project/{name}/context`) for orientation.
- Is wrapped in `<!-- docnexus:start -->` / `<!-- docnexus:end -->` markers so regeneration only rewrites that block, preserving the user's own content. A `--skip-context-files` flag opts out.

---

## XI. Setup & Editor Integration

Mirror GitNexus's zero-config onboarding so the tool is usable without hand-editing JSON.

- **`docnexus setup`** — auto-detect installed editors (Claude Code, Cursor, VS Code agents) and write the correct MCP server config (`command`, `args` for the stdio server) into each one's global config. Run once; idempotent.
- **`docnexus setup -c <editors>`** — scope setup to a comma-separated subset.
- **Optional editor hook (Claude Code)** — a PreToolUse/PostToolUse hook that, when the agent is about to edit a file under an indexed PRD folder, injects a reminder to run `prd_impact` first. This is the highest-value integration: it turns the tool from "available" into "actually used." Ships opt-in.
- **`docnexus uninstall`** — reverse `setup`: remove the MCP entries and hooks it added. Dry-run by default, `--force` to apply.

---

## XII. Build Order

Build in this order — each step is independently testable. The headless indexer and MCP server come first since they are the primary surface; the browser UI is built last as an optional companion.

- **Step 1 — Folder loading + parsing (CLI):** A headless indexer loads `.md` files (honoring `.docnexusignore`, see §IX), parses markdown structure, and extracts explicit links. Print a file tree and doc count to stdout. No browser yet.
- **Step 2 — LLM extraction pipeline (CLI):** Read the API key from env/config. Send each doc through the extraction prompt with validation, retry/backoff, and per-doc failure isolation (§III.2). Write raw extraction results (entity list, relationship list) to a debug JSON file. This is where you validate extraction quality.
- **Step 3 — Incremental cache + entity resolution + graph assembly (CLI):** Add the per-doc extraction cache (§III.3) so reindex only re-extracts changed docs. Merge duplicate entities, build the graph with `graphology`, and write `<folder>/.docnexus/graph.json` via atomic write under a lock, stamped with `schemaVersion` and `folderHash` (§III.6). With `--review` the CLI prints the proposed model + merges and waits for approval; otherwise it runs in Off mode. Register the project in `~/.docnexus/registry.json`. This produces the canonical on-disk graph.
- **Step 4 — MCP server:** Wrap the graph engine in a Node.js stdio MCP server exposing `prd_list_projects`, `prd_query`, `prd_context`, `prd_impact`, `prd_index_status`, and `prd_reindex`, plus the read-first resources (§VI). Read the registry, load each project's `graph.json` lazily, and surface the `stale` hint (§III.7). This is where the tool becomes useful from Claude Code — the extract → match → traverse pipeline runs behind `prd_impact`/`prd_query`.
- **Step 5 — Text fallback:** Add the TF-IDF index, surface "Weakly Related" docs the graph missed in `prd_query` results.
- **Step 6 — Conflict severity:** Implement the severity judgment pass. Attach severity + rationale to each surfaced connection in `prd_impact` output. Validate that the LLM judgments are directionally reasonable (HIGH results should involve CONSTRAINED_BY or DEFINES edges).
- **Step 7 — Setup + AI context files (CLI):** Add `docnexus setup` (writes MCP config for detected editors) and AI context file generation (§X) so agents know the tools exist and when to call them. Optionally add the editor hook that nudges `prd_impact` before a PRD edit.
- **Step 8 — Optional browser UI:** Build the three-pane companion that reads the same `<folder>/.docnexus/graph.json`. Interactive graph visualization, the review-gate panel, result cards with severity badges, graph ↔ panel interaction, loading states, and progress indicators during indexing.
