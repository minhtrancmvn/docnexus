import { promises as fs } from "node:fs";
import path from "node:path";
import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { analyzeDraft } from "./analyze.js";
import { detectChanges } from "./changes.js";
import { CHECK_DESCRIPTIONS, CHECK_KINDS, checkProject, type CheckKind, type CheckLevel } from "./check.js";
import { renderExport, writeExports, type ExportFormat } from "./export.js";
import { tracePath } from "./trace.js";
import {
  ProjectCache,
  ProjectError,
  checkStaleness,
  contextFor,
  docsFor,
  impactFor,
  loadProject,
  matchNodes,
  resolveEntry,
  searchNodes,
  type Project,
  type Staleness,
} from "./engine.js";
import { EXTRACTION_INSTRUCTIONS } from "./extract.js";
import { buildProject, entityCandidates, nextDocs, reindexFolder, scanFolder, submitExtractions } from "./indexer.js";
import { SEVERITY_GUIDE, attachSnippets } from "./judge.js";
import { PACKAGE } from "./pkg.js";
import { files, readJson, readRegistry } from "./store.js";
import { weaklyRelated } from "./tfidf.js";
import { SCHEMA_VERSION, type MetaFile } from "./types.js";

export interface McpOptions {
  idleMs?: number;
}

const SERVER_INSTRUCTIONS = `DocNexus is a knowledge graph over a folder of markdown PRDs: entities, attributes, business rules, and which docs define or reference them. It makes no LLM calls itself. You (the agent) read the docs and make the judgments.

Querying (project must be built):
- Before editing or adding a PRD, call prd_impact for each entity or attribute it touches (or prd_analyze for a whole draft) and review HIGH connections.
- prd_query / prd_context to look things up; prd_trace to see how two things connect.
- prd_check lists consistency problems (undefined entities, conflicting types, broken links, ...).
- prd_export produces a data dictionary or a Mermaid ER diagram.
- If a response says stale: true, refresh the index.

Indexing or refreshing a folder:
1. prd_reindex (pass path the first time). It reports how many docs are pending.
2. Loop: prd_next_docs -> read each doc -> prd_submit_extractions, until pending is 0.
3. After PRDs changed (not on the first build): prd_detect_changes shows what changed semantically and which other PRDs it hits. Review it before rebuilding.
4. prd_entity_candidates -> decide which entities are the same concept.
5. prd_build_graph with your merges. This also makes the current state the baseline for the next prd_detect_changes.
Only new or changed docs are pending after a refresh.`;

const projectParam = z.string().optional().describe("Registered project name or folder path. Optional when only one project is registered.");

const extractionShape = z
  .object({
    docType: z.enum(["specification", "definition", "flow"]),
    entities: z.array(z.any()).optional(),
    relationships: z.array(z.any()).optional(),
    rules: z.array(z.any()).optional(),
  })
  .passthrough()
  .describe("Structured extraction as described by prd_next_docs.instructions.");

function text(value: unknown) {
  return { content: [{ type: "text" as const, text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }] };
}

function failure(err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  return { content: [{ type: "text" as const, text: message }], isError: true };
}

export function createMcpServer(options: McpOptions = {}): { server: McpServer; close: () => void } {
  const cache = new ProjectCache(options.idleMs);
  const staleCache = new Map<string, { at: number; value: Staleness }>();

  /** Staleness is a hint, never a block. Cached for a few seconds so bursts of calls don't rescan the folder. */
  async function staleHint(project: Project): Promise<Record<string, unknown>> {
    const hit = staleCache.get(project.entry.path);
    let s: Staleness;
    if (hit && Date.now() - hit.at < 5000) s = hit.value;
    else {
      s = await checkStaleness(project);
      staleCache.set(project.entry.path, { at: Date.now(), value: s });
    }
    return s.stale
      ? { stale: true, staleReason: s.reason, staleDocs: { changed: s.changed, added: s.added, removed: s.removed }, hint: "Call prd_reindex to find the docs that need re-extraction." }
      : {};
  }

  const server = new McpServer({ name: "docnexus", version: PACKAGE.version }, { instructions: SERVER_INSTRUCTIONS });

  const guarded =
    <A>(fn: (args: A) => Promise<unknown>) =>
    async (args: A) => {
      try {
        return text(await fn(args));
      } catch (err) {
        return failure(err);
      }
    };

  /** Drop caches for a project after its files change. */
  const invalidate = (root: string) => {
    cache.invalidate(root);
    staleCache.delete(root);
  };

  server.registerTool(
    "prd_list_projects",
    { description: "List registered PRD projects: counts, indexedAt, whether built, and stale flag. Read first when multiple projects exist." },
    guarded(async () => {
      const out = [];
      for (const e of await readRegistry()) {
        const meta = await readJson<MetaFile>(files.meta(e.path));
        if (!meta) {
          out.push({ name: e.name, path: e.path, built: false, hint: "Run the indexing workflow (prd_reindex, prd_next_docs, ...)." });
          continue;
        }
        try {
          const p = await cache.get(e.path);
          out.push({ name: e.name, path: e.path, built: true, counts: p.meta.counts, indexedAt: e.indexedAt, stale: (await checkStaleness(p)).stale });
        } catch (err) {
          out.push({ name: e.name, path: e.path, built: true, error: (err as Error).message });
        }
      }
      return { projects: out };
    }),
  );

  // ---- Indexing (agent-driven) --------------------------------------------

  server.registerTool(
    "prd_reindex",
    {
      description:
        "Register a PRD folder (pass `path` the first time) or rescan a registered one after PRDs changed. Reports how many docs still need an extraction from you. Does not build the graph.",
      inputSchema: {
        project: projectParam,
        path: z.string().optional().describe("Absolute path of the PRD folder. Needed only to register a new project."),
        force: z.boolean().optional().describe("Discard cached extractions so every doc is pending again."),
      },
    },
    guarded(async ({ project, path: folder, force }: { project?: string; path?: string; force?: boolean }) => {
      const root = folder ? path.resolve(folder) : (await resolveEntry(project)).path;
      const result = await reindexFolder(root, { force });
      invalidate(root);
      return { project: result.registry.name, path: result.registry.path, built: result.built, docs: result.docs, ignored: result.ignored, cached: result.cached, pending: result.pending, next: result.next };
    }),
  );

  server.registerTool(
    "prd_next_docs",
    {
      description:
        "Get the next pending PRDs to extract, with their full text and the extraction instructions. Read each doc, then submit with prd_submit_extractions. Call repeatedly until pending is 0.",
      inputSchema: {
        project: projectParam,
        limit: z.number().int().min(1).max(10).optional().describe("Max docs to return (default 3)."),
        skip: z.array(z.string()).optional().describe("Doc paths to skip, e.g. ones you could not extract."),
      },
    },
    guarded(async ({ project, limit, skip }: { project?: string; limit?: number; skip?: string[] }) => {
      const entry = await resolveEntry(project);
      const r = await nextDocs(entry.path, { limit, skip });
      return { instructions: EXTRACTION_INSTRUCTIONS, ...r };
    }),
  );

  server.registerTool(
    "prd_submit_extractions",
    {
      description: "Submit your structured extractions for docs returned by prd_next_docs. Each is validated; rejected ones come back with the reason so you can fix and resubmit.",
      inputSchema: {
        project: projectParam,
        extractions: z
          .array(z.object({ path: z.string(), sha1: z.string().optional().describe("Pass the sha1 from prd_next_docs."), extraction: extractionShape }))
          .min(1),
      },
    },
    guarded(async ({ project, extractions }: { project?: string; extractions: { path: string; sha1?: string; extraction: unknown }[] }) => {
      const entry = await resolveEntry(project);
      const r = await submitExtractions(entry.path, extractions);
      return { ...r, next: r.pending ? "Call prd_next_docs for the remaining docs." : "All docs extracted. Call prd_entity_candidates, then prd_build_graph." };
    }),
  );

  server.registerTool(
    "prd_entity_candidates",
    {
      description:
        "List every entity found across the submitted extractions (names, spellings, attributes, doc counts) so you can decide which are the same concept. Also shows merges and deletions from earlier builds.",
      inputSchema: { project: projectParam },
    },
    guarded(async ({ project }: { project?: string }) => entityCandidates((await resolveEntry(project)).path)),
  );

  server.registerTool(
    "prd_build_graph",
    {
      description:
        "Build (or rebuild) the graph from the submitted extractions, applying your entity merges and deletions. Omitted fields reuse the decisions from the previous build; pass an empty array to clear them. Docs without an extraction are included as document nodes only.",
      inputSchema: {
        project: projectParam,
        merges: z
          .array(z.object({ canonical: z.string(), aliases: z.array(z.string()).min(1), reason: z.string().optional() }))
          .optional()
          .describe('Groups of entity names that are the same concept, e.g. { canonical: "User", aliases: ["User Profile"] }.'),
        deleted_entities: z.array(z.string()).optional().describe("Entity names to remove (hallucinated or out of scope)."),
        role_overrides: z
          .record(z.string(), z.enum(["defines", "references"]))
          .optional()
          .describe('Keys are "<doc path>::<entity name>". Forces defines/references for that doc.'),
        write_context_files: z.boolean().optional().describe("Also write a managed block into AGENTS.md and CLAUDE.md in the PRD folder. Default false."),
      },
    },
    guarded(
      async ({ project, merges, deleted_entities, role_overrides, write_context_files }: {
        project?: string;
        merges?: { canonical: string; aliases: string[]; reason?: string }[];
        deleted_entities?: string[];
        role_overrides?: Record<string, "defines" | "references">;
        write_context_files?: boolean;
      }) => {
        const entry = await resolveEntry(project);
        const r = await buildProject(entry.path, { merges, deletedEntities: deleted_entities, roleOverrides: role_overrides, writeContextFiles: write_context_files });
        invalidate(entry.path);
        return { project: r.registry.name, counts: r.meta.counts, pendingDocs: r.pendingDocs, warnings: r.warnings, contextFiles: r.contextFiles };
      },
    ),
  );

  // ---- Querying -----------------------------------------------------------

  server.registerTool(
    "prd_query",
    {
      description: "Search the PRD domain graph for entities, attributes, rules, and docs matching a natural-language query. Also returns text-similar docs the graph missed.",
      inputSchema: { query: z.string().min(1), project: projectParam, limit: z.number().int().min(1).max(50).optional() },
    },
    guarded(async ({ query, project, limit }: { query: string; project?: string; limit?: number }) => {
      const p = await cache.get(project);
      const hits = searchNodes(p, query, limit ?? 5).map(({ node, score }) => ({
        type: node.type,
        name: node.name,
        score: Math.round(score * 100) / 100,
        ...(node.description ? { description: node.description } : {}),
        ...(node.path ? { path: node.path } : {}),
        definedIn: docsFor(p, node.id, "DEFINES").map((d) => d.path),
        referencedIn: docsFor(p, node.id, "REFERENCES").map((d) => d.path),
      }));
      const found = new Set(hits.flatMap((h) => [...h.definedIn, ...h.referencedIn, ...(h.path ? [h.path] : [])]));
      return { query, results: hits, weaklyRelated: await weaklyRelated(p, query, found, 5), ...(await staleHint(p)) };
    }),
  );

  server.registerTool(
    "prd_context",
    {
      description: "360-degree view of one entity, attribute, rule, or document: edges in and out, which docs define and reference it, and connected entities.",
      inputSchema: {
        name: z.string().min(1).describe('Entity ("Walker"), attribute ("Walker.timeslot"), rule fragment, or doc path.'),
        project: projectParam,
        file_path: z.string().optional().describe("Doc path used to disambiguate when several nodes match."),
      },
    },
    guarded(async ({ name, project, file_path }: { name: string; project?: string; file_path?: string }) => {
      const p = await cache.get(project);
      let matches = matchNodes(p, name, 5);
      if (file_path && matches.length > 1) {
        const preferred = matches.filter((m) => [...docsFor(p, m.node.id, "DEFINES"), ...docsFor(p, m.node.id, "REFERENCES")].some((d) => d.path === file_path));
        if (preferred.length) matches = preferred;
      }
      if (matches.length === 0) return { error: `Nothing in the graph matches "${name}".`, ...(await staleHint(p)) };
      const [first, ...rest] = matches;
      const view = contextFor(p, first!.node);
      if (first!.how === "text" && rest.length) view.ambiguousWith = rest.map((m) => `${m.node.type} ${m.node.name}`);
      return { ...view, ...(await staleHint(p)) };
    }),
  );

  server.registerTool(
    "prd_impact",
    {
      description:
        "Blast radius for an entity or attribute: traverses the graph up to depth 2 and returns connected docs with the connection path, a baseline LOW/MEDIUM/HIGH severity, and a snippet of each doc so you can refine the judgment. Run before editing a PRD.",
      inputSchema: { entity_name: z.string().min(1).describe('Entity or attribute, e.g. "Walker" or "Walker.timeslot".'), project: projectParam },
    },
    guarded(async ({ entity_name, project }: { entity_name: string; project?: string }) => {
      const p = await cache.get(project);
      const report = impactFor(p, entity_name);
      const connections = await attachSnippets(p, report.connections, [report.matched[0]?.name ?? entity_name]);
      return { ...report, connections, severityGuide: SEVERITY_GUIDE, ...(await staleHint(p)) };
    }),
  );

  server.registerTool(
    "prd_analyze",
    {
      description:
        "Analyze a new or modified PRD (pasted text or a file path). Pass your own `extraction` of it (same shape as prd_submit_extractions) for accurate matching; without one, known entity names are scanned for. Returns directly referenced docs, entity connections with baseline severity, shared definitions, and weakly related docs.",
      inputSchema: {
        text: z.string().optional().describe("Markdown of the draft PRD."),
        file_path: z.string().optional().describe("Path to the draft, absolute or relative to the project folder. Used instead of text."),
        extraction: extractionShape.optional(),
        project: projectParam,
      },
    },
    guarded(async ({ text: draft, file_path, extraction, project }: { text?: string; file_path?: string; extraction?: unknown; project?: string }) => {
      const p = await cache.get(project);
      let body = draft;
      let rel: string | undefined;
      if (file_path) {
        const abs = path.resolve(p.entry.path, file_path);
        body = await fs.readFile(abs, "utf8");
        const r = path.relative(p.entry.path, abs).split(path.sep).join("/");
        if (!r.startsWith("..")) rel = r;
      }
      if (!body?.trim()) throw new Error("Provide `text` or a readable `file_path`.");
      const report = await analyzeDraft(p, { text: body, path: rel, extraction });
      const subjects = report.touched.map((t) => t.name);
      const entityConnections = await attachSnippets(p, report.entityConnections, subjects);
      return { ...report, entityConnections, severityGuide: SEVERITY_GUIDE, ...(await staleHint(p)) };
    }),
  );

  server.registerTool(
    "prd_check",
    {
      description:
        "Consistency checks over the built graph, no LLM: entities referenced but never defined, entities defined in several PRDs, attribute type or required/optional conflicts, differing constraints, rules that point at nothing, broken links, orphan and unextracted PRDs.",
      inputSchema: {
        project: projectParam,
        kinds: z.array(z.enum(CHECK_KINDS)).optional().describe("Only these checks. Default: all."),
        min_level: z.enum(["error", "warning", "info"]).optional().describe("Drop findings below this level. Default: info (everything)."),
        limit: z.number().int().min(1).max(1000).optional().describe("Max findings returned (default 100). Summary counts include the rest."),
      },
    },
    guarded(async ({ project, kinds, min_level, limit }: { project?: string; kinds?: CheckKind[]; min_level?: CheckLevel; limit?: number }) => {
      const p = await cache.get(project);
      const report = await checkProject(p, { kinds, minLevel: min_level, limit });
      const present = Object.keys(report.byKind) as CheckKind[];
      return { ...report, kinds: Object.fromEntries(present.map((k) => [k, CHECK_DESCRIPTIONS[k]])), ...(await staleHint(p)) };
    }),
  );

  server.registerTool(
    "prd_export",
    {
      description:
        "Export the graph as a markdown data dictionary (entities, fields, types, constraints, defining PRDs, rules) or a Mermaid erDiagram. Returns the text; with write=true also saves it under <folder>/.docnexus/exports/.",
      inputSchema: {
        project: projectParam,
        format: z.enum(["dictionary", "erd"]),
        entities: z.array(z.string()).optional().describe("Only these entities. Default: all."),
        depth: z.number().int().min(0).max(5).optional().describe("With `entities`, also include entities this many relationship hops away."),
        write: z.boolean().optional().describe("Also write the file(s) to <folder>/.docnexus/exports/."),
      },
    },
    guarded(async ({ project, format, entities, depth, write }: { project?: string; format: ExportFormat; entities?: string[]; depth?: number; write?: boolean }) => {
      const p = await cache.get(project);
      const scope = { entities, depth };
      const result = renderExport(p, format, scope);
      const written = write ? await writeExports(p, files.exports(p.entry.path), [format], scope) : [];
      return { ...result, ...(written.length ? { written } : {}), ...(await staleHint(p)) };
    }),
  );

  server.registerTool(
    "prd_trace",
    {
      description:
        'Shortest connection between two things in the graph, e.g. "how is Walker connected to Payout?". Endpoints can be entities, attributes ("Walker.timeslot"), rules, or doc paths. Prefers domain edges over "both appear in the same PRD".',
      inputSchema: {
        from: z.string().min(1),
        to: z.string().min(1),
        project: projectParam,
        max_hops: z.number().int().min(1).max(12).optional().describe("Default 6."),
      },
    },
    guarded(async ({ from, to, project, max_hops }: { from: string; to: string; project?: string; max_hops?: number }) => {
      const p = await cache.get(project);
      return { ...tracePath(p, from, to, { maxHops: max_hops }), ...(await staleHint(p)) };
    }),
  );

  server.registerTool(
    "prd_detect_changes",
    {
      description:
        "What changed in the PRDs since the last build, semantically: added, removed, or changed entities, fields, types, constraints, rules, and relationships per PRD, plus which other PRDs each change hits, with baseline severity and snippets. Run after re-extracting changed docs and before prd_build_graph.",
      inputSchema: { project: projectParam },
    },
    guarded(async ({ project }: { project?: string }) => {
      const p = await cache.get(project);
      const report = await detectChanges(p);
      const subjects = report.docs.flatMap((d) => d.changes.map((c) => c.subject.split(" ")[0] ?? c.subject));
      const affected = await attachSnippets(p, report.affected, [...new Set(subjects)].slice(0, 10));
      return { ...report, affected, severityGuide: SEVERITY_GUIDE };
    }),
  );

  server.registerTool(
    "prd_index_status",
    {
      description: "Index status: whether built, doc/entity/relationship counts, last indexed time, docs still pending extraction, and whether PRDs changed on disk since the build.",
      inputSchema: { project: projectParam },
    },
    guarded(async ({ project }: { project?: string }) => {
      const entry = await resolveEntry(project);
      const meta = await readJson<MetaFile>(files.meta(entry.path));
      if (!meta) {
        const scan = await scanFolder(entry.path);
        return { project: entry.name, path: entry.path, built: false, docs: scan.docs.length, pending: scan.pending.length, next: "Run the indexing workflow: prd_next_docs, prd_submit_extractions, prd_build_graph." };
      }
      let p: Project;
      try {
        p = await cache.get(entry.path);
      } catch (err) {
        if (err instanceof ProjectError && /schemaVersion/.test(err.message)) {
          return { project: entry.name, built: true, stale: true, staleReason: "schema", expectedSchemaVersion: SCHEMA_VERSION, message: err.message };
        }
        throw err;
      }
      const s = await checkStaleness(p);
      const scan = await scanFolder(entry.path);
      return {
        project: entry.name,
        path: entry.path,
        built: true,
        counts: p.meta.counts,
        indexedAt: p.meta.indexedAt,
        folderHash: p.meta.folderHash,
        pending: scan.pending.length,
        stale: s.stale,
        ...(s.stale ? { staleReason: s.reason, staleDocs: { changed: s.changed, added: s.added, removed: s.removed } } : {}),
      };
    }),
  );

  // ---- Resources ----------------------------------------------------------

  const json = (uri: URL, value: unknown) => ({ contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify(value, null, 2) }] });

  server.registerResource("projects", "docnexus://projects", { description: "All registered projects. Read this first.", mimeType: "application/json" }, async (uri) => json(uri, await readRegistry()));

  const nameList = async () => ({ resources: (await readRegistry()).map((e) => ({ uri: `docnexus://project/${e.name}/context`, name: `${e.name} context` })) });

  server.registerResource(
    "project-context",
    new ResourceTemplate("docnexus://project/{name}/context", { list: nameList }),
    { description: "Project overview: counts, doc types, staleness, and available tools.", mimeType: "application/json" },
    async (uri, { name }) => {
      const p = await cache.get(String(name));
      const docTypes: Record<string, number> = {};
      p.graph.forEachNode((_id, n) => {
        if (n.type === "document") docTypes[n.docType ?? "unknown"] = (docTypes[n.docType ?? "unknown"] ?? 0) + 1;
      });
      return json(uri, {
        project: p.entry.name,
        path: p.entry.path,
        counts: p.meta.counts,
        docTypes,
        indexedAt: p.meta.indexedAt,
        ...(await staleHint(p)),
        tools: ["prd_list_projects", "prd_query", "prd_context", "prd_impact", "prd_analyze", "prd_index_status", "prd_reindex", "prd_next_docs", "prd_submit_extractions", "prd_entity_candidates", "prd_build_graph", "prd_check", "prd_export", "prd_trace", "prd_detect_changes"],
        workflow: "Before editing or adding a PRD, run prd_impact on the entities it touches and review HIGH-severity connections.",
      });
    },
  );

  server.registerResource(
    "project-entities",
    new ResourceTemplate("docnexus://project/{name}/entities", { list: undefined }),
    { description: "Entity list with aliases and attribute counts.", mimeType: "application/json" },
    async (uri, { name }) => {
      const p = await cache.get(String(name));
      const entities: unknown[] = [];
      p.graph.forEachNode((id, n) => {
        if (n.type !== "entity") return;
        let attributes = 0;
        p.graph.forEachOutEdge(id, (_k, a) => {
          if (a.type === "HAS_ATTRIBUTE") attributes++;
        });
        entities.push({ name: n.name, aliases: n.aliases ?? [], attributes, definedIn: docsFor(p, id, "DEFINES").map((d) => d.path) });
      });
      return json(uri, entities);
    },
  );

  server.registerResource(
    "project-graph",
    new ResourceTemplate("docnexus://project/{name}/graph", { list: undefined }),
    { description: "Raw graph (nodes and edges).", mimeType: "application/json" },
    async (uri, { name }) => {
      const p = await loadProject(await resolveEntry(String(name)));
      return json(uri, {
        schemaVersion: p.meta.schemaVersion,
        nodes: p.graph.mapNodes((_id, a) => a),
        edges: p.graph.mapEdges((_k, a, source, target) => ({ source, target, ...a })),
      });
    },
  );

  return { server, close: () => cache.close() };
}

export async function runMcpStdio(options: McpOptions = {}): Promise<void> {
  const { server } = createMcpServer(options);
  await server.connect(new StdioServerTransport());
}
