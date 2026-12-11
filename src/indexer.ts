import { promises as fs } from "node:fs";
import { writeContextFiles } from "./contextfiles.js";
import { clearCache, docForExtraction, readCached, writeCached, type DocForExtraction } from "./extract.js";
import { buildGraph, graphCounts, toGraphFile } from "./graph.js";
import { computeFolderHash, loadFolder } from "./loader.js";
import { inferMetadata, parseDoc } from "./parser.js";
import { buildKeyMap, collectEntityNames, displayName, normalizationMerges, normalizeName } from "./resolve.js";
import { buildTfidf, writeTfidf } from "./tfidf.js";
import { acquireLock, files, projectDir, readJson, registerProject, writeJsonAtomic, type RegistryEntry } from "./store.js";
import {
  ExtractionSchema,
  SCHEMA_VERSION,
  type Decisions,
  type DocMetadata,
  type Extraction,
  type LoadedDoc,
  type MergeProposal,
  type MetaFile,
  type ParsedDoc,
} from "./types.js";

/**
 * Indexing is driven by the calling agent: the server scans the folder and hands out docs
 * (`nextDocs`), the agent reads them and submits structured extractions (`submitExtractions`),
 * then asks for the entity list (`entityCandidates`), decides merges, and calls `buildProject`.
 * The server itself makes no LLM calls.
 */

export interface Scan {
  docs: LoadedDoc[];
  parsed: Map<string, ParsedDoc>;
  metadata: Map<string, DocMetadata>;
  folderHash: string;
  ignoredCount: number;
  /** Docs with no cached extraction for their current content. */
  pending: LoadedDoc[];
  extractions: Map<string, Extraction>;
}

export async function scanFolder(root: string): Promise<Scan> {
  const { docs, ignoredCount } = await loadFolder(root);
  if (docs.length === 0) throw new Error(`No markdown files found under ${root}`);
  const known = new Set(docs.map((d) => d.path));
  const parsed = new Map<string, ParsedDoc>();
  const metadata = new Map<string, DocMetadata>();
  for (const d of docs) {
    const p = parseDoc(d, known);
    parsed.set(d.path, p);
    metadata.set(d.path, inferMetadata(d.path, p.title));
  }
  const extractions = new Map<string, Extraction>();
  const pending: LoadedDoc[] = [];
  for (const d of docs) {
    const hit = await readCached(files.extractionCache(root), d.sha1);
    if (hit) extractions.set(d.path, hit);
    else pending.push(d);
  }
  return { docs, parsed, metadata, folderHash: computeFolderHash(docs), ignoredCount, pending, extractions };
}

export interface ReindexResult {
  registry: RegistryEntry;
  built: boolean;
  docs: number;
  ignored: number;
  cached: number;
  pending: number;
  next: string;
}

/**
 * Register a folder (first use) or rescan it (after PRDs changed). Does not build the graph:
 * it reports which docs still need an extraction from the agent.
 */
export async function reindexFolder(root: string, opts: { force?: boolean } = {}): Promise<ReindexResult> {
  const release = await acquireLock(root);
  try {
    if (opts.force) await clearCache(files.extractionCache(root));
    const scan = await scanFolder(root);
    // Keep the built index's identity so loaded copies stay valid until the next build.
    const meta = await readJson<MetaFile>(files.meta(root));
    const registry = await registerProject(root, {
      indexedAt: meta?.indexedAt ?? "",
      folderHash: meta?.folderHash ?? scan.folderHash,
    });
    const pending = scan.pending.length;
    return {
      registry,
      built: Boolean(meta),
      docs: scan.docs.length,
      ignored: scan.ignoredCount,
      cached: scan.docs.length - pending,
      pending,
      next: pending
        ? "Call prd_next_docs, extract each doc, then prd_submit_extractions. Repeat until pending is 0, then prd_entity_candidates and prd_build_graph."
        : meta && meta.folderHash === scan.folderHash
          ? "Index is up to date."
          : "All docs are extracted. Call prd_build_graph (optionally after prd_entity_candidates).",
    };
  } finally {
    await release();
  }
}

export interface InitResult extends ReindexResult {
  contextFiles: string[];
  prompt: string;
}

/** `docnexus init`: register the folder, optionally write the agent context block, and say what to ask the agent. */
export async function initProject(root: string, opts: { contextFiles?: boolean } = {}): Promise<InitResult> {
  const r = await reindexFolder(root);
  const contextFiles = opts.contextFiles === false ? [] : await writeContextFiles(root, r.registry.name);
  return {
    ...r,
    contextFiles,
    prompt: `Index the PRDs in ${r.registry.path} with DocNexus (project "${r.registry.name}").`,
  };
}

export interface NextDocs {
  instructions?: string;
  docs: DocForExtraction[];
  pending: number;
}

/** Hand out up to `limit` pending docs, stopping once `maxChars` of content is queued (always at least one). */
export async function nextDocs(root: string, opts: { limit?: number; maxChars?: number; skip?: string[] } = {}): Promise<NextDocs> {
  const scan = await scanFolder(root);
  const skip = new Set(opts.skip ?? []);
  const limit = opts.limit ?? 3;
  const maxChars = opts.maxChars ?? 40_000;
  const out: DocForExtraction[] = [];
  let chars = 0;
  for (const d of scan.pending) {
    if (skip.has(d.path)) continue;
    if (out.length >= limit || (out.length > 0 && chars + d.content.length > maxChars)) break;
    out.push(docForExtraction(d, scan.parsed.get(d.path)!));
    chars += d.content.length;
  }
  return { docs: out, pending: scan.pending.length };
}

export interface SubmitItem {
  path: string;
  /** The sha1 returned by prd_next_docs. If the doc changed since, the submission is rejected. */
  sha1?: string;
  extraction: unknown;
}

export interface SubmitResult {
  accepted: string[];
  rejected: { path: string; error: string }[];
  pending: number;
}

export async function submitExtractions(root: string, items: SubmitItem[]): Promise<SubmitResult> {
  const { docs } = await loadFolder(root);
  const byPath = new Map(docs.map((d) => [d.path, d]));
  const accepted: string[] = [];
  const rejected: SubmitResult["rejected"] = [];
  for (const item of items) {
    const doc = byPath.get(item.path);
    if (!doc) {
      rejected.push({ path: item.path, error: "Not an indexed doc. Use the exact path from prd_next_docs." });
      continue;
    }
    if (item.sha1 && item.sha1 !== doc.sha1) {
      rejected.push({ path: item.path, error: "The doc changed since prd_next_docs. Fetch it again and re-extract." });
      continue;
    }
    const parsed = ExtractionSchema.safeParse(item.extraction);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      rejected.push({ path: item.path, error: `Invalid extraction at ${issue?.path.join(".") || "(root)"}: ${issue?.message}` });
      continue;
    }
    await writeCached(files.extractionCache(root), doc.sha1, parsed.data);
    accepted.push(item.path);
  }
  const scan = await scanFolder(root);
  return { accepted, rejected, pending: scan.pending.length };
}

// ---- Entity resolution and build ---------------------------------------------

export interface EntityCandidate {
  key: string;
  name: string;
  spellings: string[];
  attributes: string[];
  docs: number;
}

export interface Candidates {
  pending: number;
  entities: EntityCandidate[];
  /** Already applied automatically on build: different spellings of one normalized name. */
  normalizationMerges: MergeProposal[];
  /** Merges, deletions, and role overrides the agent decided on earlier builds. */
  decisions: Decisions;
  guidance: string;
}

export async function loadDecisions(root: string): Promise<Decisions> {
  const stored = await readJson<Decisions>(files.decisions(root));
  return stored && stored.schemaVersion === SCHEMA_VERSION
    ? stored
    : { schemaVersion: SCHEMA_VERSION, merges: [], deletedEntities: [], roleOverrides: {} };
}

export async function entityCandidates(root: string): Promise<Candidates> {
  const scan = await scanFolder(root);
  const names = collectEntityNames(scan.extractions);
  const entities: EntityCandidate[] = [...names.entries()]
    .map(([key, obs]) => ({
      key,
      name: displayName(obs),
      spellings: [...new Set(obs.map((o) => o.raw))].sort(),
      attributes: [...new Set(obs.flatMap((o) => o.attributes))].sort(),
      docs: [...scan.extractions.values()].filter((ex) => ex.entities.some((e) => normalizeName(e.name) === key) || ex.relationships.some((r) => normalizeName(r.from) === key || normalizeName(r.to) === key)).length,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return {
    pending: scan.pending.length,
    entities,
    normalizationMerges: normalizationMerges(names),
    decisions: await loadDecisions(root),
    guidance:
      "Find entities that are the SAME concept under different names (e.g. 'User' and 'User Profile' sharing email and first_name) and pass them to prd_build_graph as merges. Be conservative: do not merge entities that are only related (Walker and Job). Also list any hallucinated or out-of-scope entities in deleted_entities. Normalization merges (case, articles, plurals) are applied automatically.",
  };
}

export interface ResolvedModel {
  /** Normalization merges plus the agent's merges. */
  merges: MergeProposal[];
  /** Raw entity name -> canonical key. */
  rootOf: (name: string) => string;
  /** Canonical keys removed by the agent. */
  deletedEntities: string[];
  /** `${docPath}::${canonicalKey}` -> forced role. */
  roleOverrides: Record<string, "defines" | "references">;
  warnings: string[];
}

/** Apply stored decisions to a set of extractions. Shared by the build, checks, and change detection. */
export function resolveModel(extractions: Map<string, Extraction>, decisions: Decisions): ResolvedModel {
  const names = collectEntityNames(extractions);
  const known = new Set(names.keys());
  const warnings: string[] = [];
  // Names the agent gave that match nothing in the current extractions are reported, not fatal.
  for (const m of decisions.merges) {
    for (const n of [m.canonical, ...m.aliases]) {
      if (!known.has(normalizeName(n))) warnings.push(`Merge refers to unknown entity "${n}"; ignored.`);
    }
  }
  const merges = [...normalizationMerges(names), ...decisions.merges];
  const keyMap = buildKeyMap(merges, known);
  const rootOf = (n: string) => keyMap.get(normalizeName(n)) ?? normalizeName(n);
  for (const d of decisions.deletedEntities) {
    if (!known.has(normalizeName(d))) warnings.push(`Deleted entity "${d}" matches nothing; ignored.`);
  }
  const roleOverrides: Record<string, "defines" | "references"> = {};
  for (const [k, role] of Object.entries(decisions.roleOverrides)) {
    const [docPath, ...rest] = k.split("::");
    roleOverrides[`${docPath}::${rootOf(rest.join("::"))}`] = role;
  }
  return { merges, rootOf, deletedEntities: decisions.deletedEntities.map(rootOf), roleOverrides, warnings };
}

/** The extractions the last build used, so later changes can be diffed against them. */
export interface Baseline {
  schemaVersion: number;
  indexedAt: string;
  docs: Record<string, { sha1: string; extraction: Extraction | null }>;
}

/**
 * Load the last build's baseline. Indexes built before baselines existed fall back to the
 * extraction cache via meta.docHashes (missing entries come back as null).
 */
export async function loadBaseline(root: string): Promise<Baseline | null> {
  const stored = await readJson<Baseline>(files.baseline(root));
  if (stored && stored.schemaVersion === SCHEMA_VERSION) return stored;
  const meta = await readJson<MetaFile>(files.meta(root));
  if (!meta) return null;
  const docs: Baseline["docs"] = {};
  for (const [p, sha] of Object.entries(meta.docHashes ?? {})) {
    docs[p] = { sha1: sha, extraction: await readCached(files.extractionCache(root), sha) };
  }
  return { schemaVersion: SCHEMA_VERSION, indexedAt: meta.indexedAt, docs };
}

export interface BuildInput {
  /** Replaces the stored agent merges when given. */
  merges?: { canonical: string; aliases: string[]; reason?: string }[];
  /** Replaces the stored deletions when given. */
  deletedEntities?: string[];
  roleOverrides?: Record<string, "defines" | "references">;
  writeContextFiles?: boolean;
}

export interface BuildResult {
  registry: RegistryEntry;
  meta: MetaFile;
  /** Docs with no extraction: they are in the graph as document nodes with no entities. */
  pendingDocs: string[];
  warnings: string[];
  contextFiles: string[];
}

export async function buildProject(root: string, input: BuildInput = {}): Promise<BuildResult> {
  const release = await acquireLock(root);
  try {
    const scan = await scanFolder(root);
    const decisions = await loadDecisions(root);
    if (input.merges) {
      decisions.merges = input.merges.map((m) => ({
        canonical: m.canonical,
        aliases: m.aliases,
        source: "agent" as const,
        approved: true,
        reason: m.reason,
      }));
    }
    if (input.deletedEntities) decisions.deletedEntities = input.deletedEntities;
    if (input.roleOverrides) decisions.roleOverrides = input.roleOverrides;

    const model = resolveModel(scan.extractions, decisions);
    const { merges, deletedEntities, roleOverrides, warnings } = model;
    const graph = buildGraph({ docs: scan.docs, parsed: scan.parsed, metadata: scan.metadata, extractions: scan.extractions, merges, deletedEntities, roleOverrides });
    const graphFile = toGraphFile(graph);
    const meta: MetaFile = {
      schemaVersion: SCHEMA_VERSION,
      folderHash: scan.folderHash,
      docHashes: Object.fromEntries(scan.docs.map((d) => [d.path, d.sha1])),
      indexedAt: new Date().toISOString(),
      counts: graphCounts(graphFile),
      extractionErrors: scan.pending.map((d) => ({ path: d.path, error: "No extraction submitted" })),
    };

    await fs.mkdir(projectDir(root), { recursive: true });
    await writeTfidf(root, buildTfidf(scan.docs));
    await writeJsonAtomic(files.graph(root), graphFile);
    await writeJsonAtomic(files.meta(root), meta);
    await writeJsonAtomic(files.decisions(root), decisions);
    const baseline: Baseline = {
      schemaVersion: SCHEMA_VERSION,
      indexedAt: meta.indexedAt,
      docs: Object.fromEntries(scan.docs.map((d) => [d.path, { sha1: d.sha1, extraction: scan.extractions.get(d.path) ?? null }])),
    };
    await writeJsonAtomic(files.baseline(root), baseline);
    const registry = await registerProject(root, { indexedAt: meta.indexedAt, folderHash: scan.folderHash });
    const contextFiles = input.writeContextFiles ? await writeContextFiles(root, registry.name) : [];
    return { registry, meta, pendingDocs: scan.pending.map((d) => d.path), warnings, contextFiles };
  } finally {
    await release();
  }
}
