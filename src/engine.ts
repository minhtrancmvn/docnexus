import { promises as fs } from "node:fs";
import path from "node:path";
import { fromGraphFile, type Graphology } from "./graph.js";
import { loadFolder } from "./loader.js";
import { normalizeAttr, normalizeName } from "./resolve.js";
import { tokenize } from "./tfidf.js";
import { files, readJson, readRegistry, type RegistryEntry } from "./store.js";
import { SCHEMA_VERSION, type EdgeType, type GraphFile, type GraphNode, type MetaFile } from "./types.js";

// ---- Project loading ------------------------------------------------------

export class ProjectError extends Error {}

export interface Project {
  entry: RegistryEntry;
  graph: Graphology;
  meta: MetaFile;
  /** Normalized entity name/alias -> entity node id. */
  aliasIndex: Map<string, string>;
  loadedAt: number;
}

export async function resolveEntry(name?: string): Promise<RegistryEntry> {
  const entries = await readRegistry();
  if (entries.length === 0) {
    throw new ProjectError("No projects are registered. Run `docnexus init` in the PRD folder, or call prd_reindex with its path.");
  }
  if (name) {
    const abs = path.resolve(name);
    let hit = entries.find((e) => e.name === name || e.path === abs);
    if (!hit) {
      // Same folder through a symlink (macOS /var -> /private/var, a linked docs folder, ...).
      const real = (p: string) => fs.realpath(p).catch(() => p);
      const want = await real(abs);
      for (const e of entries) {
        if ((await real(e.path)) === want) {
          hit = e;
          break;
        }
      }
    }
    if (!hit) {
      throw new ProjectError(`Unknown project "${name}". Registered: ${entries.map((e) => e.name).join(", ")}`);
    }
    return hit;
  }
  if (entries.length === 1) return entries[0]!;
  throw new ProjectError(
    `Multiple projects are registered; pass \`project\`. Choose one of: ${entries.map((e) => e.name).join(", ")}`,
  );
}

export async function loadProject(entry: RegistryEntry): Promise<Project> {
  const [graphFile, meta] = await Promise.all([
    readJson<GraphFile>(files.graph(entry.path)),
    readJson<MetaFile>(files.meta(entry.path)),
  ]);
  if (!graphFile || !meta) {
    throw new ProjectError(
      `Project "${entry.name}" has no graph yet. Call prd_reindex, then prd_next_docs / prd_submit_extractions for each pending doc, then prd_build_graph.`,
    );
  }
  if (graphFile.schemaVersion !== SCHEMA_VERSION || meta.schemaVersion !== SCHEMA_VERSION) {
    throw new ProjectError(
      `Project "${entry.name}" was indexed with schemaVersion ${graphFile.schemaVersion}, this build expects ${SCHEMA_VERSION}. Call prd_reindex with force=true and rebuild.`,
    );
  }
  const graph = fromGraphFile(graphFile);
  const aliasIndex = new Map<string, string>();
  graph.forEachNode((id, n) => {
    if (n.type !== "entity") return;
    aliasIndex.set(normalizeName(n.name), id);
    for (const a of n.aliases ?? []) if (!aliasIndex.has(normalizeName(a))) aliasIndex.set(normalizeName(a), id);
  });
  return { entry, graph, meta, aliasIndex, loadedAt: Date.now() };
}

/** Keeps loaded projects in memory and drops them after an idle period. */
export class ProjectCache {
  private projects = new Map<string, { project: Project; lastUsed: number }>();
  private timer: NodeJS.Timeout;

  constructor(private idleMs = 10 * 60_000) {
    this.timer = setInterval(() => this.evict(), Math.max(1000, idleMs / 4));
    this.timer.unref();
  }

  async get(name?: string): Promise<Project> {
    const entry = await resolveEntry(name);
    const cached = this.projects.get(entry.path);
    // A reindex rewrites the registry entry; reload if the cached copy predates it.
    if (cached && cached.project.entry.indexedAt === entry.indexedAt) {
      cached.lastUsed = Date.now();
      return cached.project;
    }
    const project = await loadProject(entry);
    this.projects.set(entry.path, { project, lastUsed: Date.now() });
    return project;
  }

  invalidate(entryPath: string): void {
    this.projects.delete(entryPath);
  }

  evict(now = Date.now()): void {
    for (const [k, v] of this.projects) if (now - v.lastUsed > this.idleMs) this.projects.delete(k);
  }

  close(): void {
    clearInterval(this.timer);
  }
}

// ---- Staleness ------------------------------------------------------------

export interface Staleness {
  stale: boolean;
  reason?: "schema" | "content";
  changed: number;
  added: number;
  removed: number;
}

export async function checkStaleness(project: Project): Promise<Staleness> {
  const { docs } = await loadFolder(project.entry.path);
  const old = project.meta.docHashes ?? {};
  let changed = 0;
  let added = 0;
  const seen = new Set<string>();
  for (const d of docs) {
    seen.add(d.path);
    if (!(d.path in old)) added++;
    else if (old[d.path] !== d.sha1) changed++;
  }
  const removed = Object.keys(old).filter((p) => !seen.has(p)).length;
  const stale = changed + added + removed > 0;
  return { stale, ...(stale ? { reason: "content" as const } : {}), changed, added, removed };
}

// ---- Matching -------------------------------------------------------------

export interface Match {
  node: GraphNode;
  score: number;
  how: "id" | "attribute" | "entity" | "text";
}

function searchableText(n: GraphNode): { primary: string; secondary: string } {
  return {
    primary: [n.name, ...(n.aliases ?? []), n.title ?? ""].join(" "),
    secondary: [n.description ?? "", n.path ?? "", (n.constraints ?? []).join(" ")].join(" "),
  };
}

/** Resolve a user-supplied name ("Walker", "Walker.timeslot", a rule fragment) to graph nodes. */
export function matchNodes(project: Project, name: string, limit = 5): Match[] {
  const g = project.graph;
  const q = name.trim();
  if (!q) return [];

  if (g.hasNode(q)) return [{ node: g.getNodeAttributes(q), score: 100, how: "id" }];
  if (g.hasNode(`doc:${q}`)) return [{ node: g.getNodeAttributes(`doc:${q}`), score: 100, how: "id" }];

  const dot = q.indexOf(".");
  if (dot > 0) {
    const entityId = project.aliasIndex.get(normalizeName(q.slice(0, dot)));
    if (entityId) {
      const attr = `attr:${entityId.slice("entity:".length)}.${normalizeAttr(q.slice(dot + 1))}`;
      if (g.hasNode(attr)) return [{ node: g.getNodeAttributes(attr), score: 100, how: "attribute" }];
    }
  }
  const entityId = project.aliasIndex.get(normalizeName(q));
  if (entityId) return [{ node: g.getNodeAttributes(entityId), score: 100, how: "entity" }];

  return searchNodes(project, q, limit).map((m) => ({ ...m, how: "text" as const }));
}

/** Token-overlap search across all node types. */
export function searchNodes(project: Project, query: string, limit = 5): { node: GraphNode; score: number }[] {
  const tokens = tokenize(query);
  if (tokens.length === 0) return [];
  const scored: { node: GraphNode; score: number }[] = [];
  project.graph.forEachNode((_id, node) => {
    const { primary, secondary } = searchableText(node);
    const p = new Set(tokenize(primary));
    const s = new Set(tokenize(secondary));
    let score = 0;
    for (const t of tokens) {
      if (p.has(t)) score += 3;
      else if (s.has(t)) score += 1;
      else if ([...p].some((w) => w.startsWith(t) || t.startsWith(w))) score += 1.5;
    }
    if (score > 0) {
      const typeBoost = node.type === "entity" ? 1.2 : node.type === "attribute" ? 1.1 : 1;
      scored.push({ node, score: (score / tokens.length) * typeBoost });
    }
  });
  scored.sort((a, b) => b.score - a.score || a.node.id.localeCompare(b.node.id));
  return scored.slice(0, limit);
}

// ---- Views over the graph -------------------------------------------------

export interface DocRef {
  path: string;
  title: string;
  platform?: string;
  featureArea?: string | null;
  docType?: string;
}

function docRef(n: GraphNode): DocRef {
  return {
    path: n.path ?? n.id.slice(4),
    title: n.title ?? n.name,
    platform: n.platform,
    featureArea: n.featureArea,
    docType: n.docType,
  };
}

export function docsFor(project: Project, nodeId: string, edge: EdgeType): DocRef[] {
  const out: DocRef[] = [];
  project.graph.forEachInEdge(nodeId, (_k, attrs, source) => {
    if (attrs.type === edge) out.push(docRef(project.graph.getNodeAttributes(source)));
  });
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

export function describeNode(n: GraphNode): string {
  if (n.type === "document") return `doc ${n.path}`;
  if (n.type === "rule") return `rule ${n.description ?? n.name}`;
  return `${n.type} ${n.name}`;
}

export interface ContextView {
  node: { id: string; type: string; name: string; aliases?: string[]; dataType?: string; constraints?: string[]; description?: string; path?: string };
  definedIn: DocRef[];
  referencedIn: DocRef[];
  attributes: { name: string; dataType?: string; constraints?: string[] }[];
  rules: { description: string; appliesTo: string[]; definedIn: DocRef[] }[];
  relatedEntities: { name: string; direction: "out" | "in"; description?: string }[];
  /** For documents: what they define, reference and link to. */
  document?: { defines: string[]; references: string[]; linksTo: string[]; linkedFrom: string[] };
  ambiguousWith?: string[];
}

export function contextFor(project: Project, node: GraphNode): ContextView {
  const g = project.graph;
  const view: ContextView = {
    node: {
      id: node.id,
      type: node.type,
      name: node.name,
      ...(node.aliases ? { aliases: node.aliases } : {}),
      ...(node.dataType ? { dataType: node.dataType } : {}),
      ...(node.constraints?.length ? { constraints: node.constraints } : {}),
      ...(node.description ? { description: node.description } : {}),
      ...(node.path ? { path: node.path } : {}),
    },
    definedIn: docsFor(project, node.id, "DEFINES"),
    referencedIn: docsFor(project, node.id, "REFERENCES"),
    attributes: [],
    rules: [],
    relatedEntities: [],
  };

  const ruleView = (ruleNodeId: string) => {
    const r = g.getNodeAttributes(ruleNodeId);
    const appliesTo: string[] = [];
    g.forEachInEdge(ruleNodeId, (_k, a, s) => {
      if (a.type === "CONSTRAINED_BY") appliesTo.push(g.getNodeAttribute(s, "name"));
    });
    return { description: r.description ?? r.name, appliesTo: appliesTo.sort(), definedIn: docsFor(project, ruleNodeId, "DEFINES") };
  };

  g.forEachOutEdge(node.id, (_k, a, _s, target) => {
    const t = g.getNodeAttributes(target);
    if (a.type === "HAS_ATTRIBUTE") {
      view.attributes.push({ name: t.name, dataType: t.dataType, constraints: t.constraints });
    } else if (a.type === "CONSTRAINED_BY") {
      view.rules.push(ruleView(target));
    } else if (a.type === "RELATES_TO") {
      view.relatedEntities.push({ name: t.name, direction: "out", description: a.description });
    }
  });
  g.forEachInEdge(node.id, (_k, a, source) => {
    if (a.type === "RELATES_TO") {
      view.relatedEntities.push({ name: g.getNodeAttribute(source, "name"), direction: "in", description: a.description });
    }
  });

  // Entity: also surface rules attached to its attributes.
  if (node.type === "entity") {
    g.forEachOutEdge(node.id, (_k, a, _s, target) => {
      if (a.type !== "HAS_ATTRIBUTE") return;
      g.forEachOutEdge(target, (_k2, a2, _s2, ruleTarget) => {
        if (a2.type === "CONSTRAINED_BY") view.rules.push(ruleView(ruleTarget));
      });
    });
  }
  if (node.type === "attribute" && node.entity) {
    const owner = g.getNodeAttributes(node.entity);
    view.relatedEntities.push({ name: owner.name, direction: "in", description: "owning entity" });
  }
  if (node.type === "rule") {
    g.forEachInEdge(node.id, (_k, a, source) => {
      if (a.type === "CONSTRAINED_BY") view.relatedEntities.push({ name: g.getNodeAttribute(source, "name"), direction: "in", description: "constrained by this rule" });
    });
  }
  if (node.type === "document") {
    const d = { defines: [] as string[], references: [] as string[], linksTo: [] as string[], linkedFrom: [] as string[] };
    g.forEachOutEdge(node.id, (_k, a, _s, target) => {
      const name = g.getNodeAttribute(target, "name");
      if (a.type === "DEFINES") d.defines.push(name);
      else if (a.type === "REFERENCES") d.references.push(name);
      else if (a.type === "LINKS_TO") d.linksTo.push(g.getNodeAttribute(target, "path") ?? name);
    });
    g.forEachInEdge(node.id, (_k, a, source) => {
      if (a.type === "LINKS_TO") d.linkedFrom.push(g.getNodeAttribute(source, "path") ?? source);
    });
    view.document = { defines: d.defines.sort(), references: d.references.sort(), linksTo: d.linksTo.sort(), linkedFrom: d.linkedFrom.sort() };
  }

  // De-duplicate rules reached twice.
  const seen = new Set<string>();
  view.rules = view.rules.filter((r) => !seen.has(r.description) && seen.add(r.description));
  return view;
}

// ---- Impact ---------------------------------------------------------------

export type Severity = "LOW" | "MEDIUM" | "HIGH";

export interface PathStep {
  from: string;
  edge: EdgeType;
  to: string;
  /** "out" when the edge points from -> to in the graph, "in" when traversed backwards. */
  direction: "out" | "in";
}

export interface Connection {
  doc: DocRef;
  depth: 1 | 2;
  score: number;
  /** How the doc relates to the touched node: defines it, references it, or is only indirectly connected. */
  relation: "defines" | "references" | "indirect";
  path: PathStep[];
  touched: string;
  rules: string[];
  severity: Severity;
  rationale: string;
}

export interface ImpactReport {
  query: string;
  matched: { id: string; type: string; name: string; how: string }[];
  summary: string;
  severity: Severity | null;
  connections: Connection[];
  truncated: number;
  rulesToReview: { description: string; definedIn: string[]; appliesTo: string[] }[];
}

const EDGE_WEIGHT: Record<EdgeType, number> = {
  CONSTRAINED_BY: 1.0,
  DEFINES: 1.0,
  REFERENCES: 0.8,
  HAS_ATTRIBUTE: 0.7,
  RELATES_TO: 0.6,
  LINKS_TO: 0.4,
};

const MAX_CONNECTIONS = 30;

/** Traverse from a touched node up to two steps, stopping at documents. */
export function traverse(project: Project, start: GraphNode): Connection[] {
  const g = project.graph;
  const found = new Map<string, Connection[]>();
  const startDefiners = new Set(docsFor(project, start.id, "DEFINES").map((d) => d.featureArea).filter(Boolean));

  const visit = (nodeId: string, path: PathStep[], visited: Set<string>) => {
    const here = g.getNodeAttributes(nodeId);
    const edges: { key: string; source: string; target: string; type: EdgeType }[] = [];
    g.forEachEdge(nodeId, (key, attrs, source, target) => edges.push({ key, source, target, type: attrs.type }));
    edges.sort((a, b) => a.key.localeCompare(b.key));
    for (const e of edges) {
      const out = e.source === nodeId;
      const otherId = out ? e.target : e.source;
      if (visited.has(otherId)) continue;
      const other = g.getNodeAttributes(otherId);
      // Document-to-document links and a doc's own other entities are not impact paths.
      if (here.type === "document") continue;
      const step: PathStep = { from: describeNode(here), edge: e.type, to: describeNode(other), direction: out ? "out" : "in" };
      const next = [...path, step];

      if (other.type === "document") {
        if (e.type === "LINKS_TO") continue;
        const depth = next.length as 1 | 2;
        const weights = next.map((s) => EDGE_WEIGHT[s.edge]);
        let score = (depth === 1 ? 1 : 0.5) * (weights.reduce((a, b) => a + b, 0) / weights.length);
        if (other.featureArea && startDefiners.has(other.featureArea)) score *= 1.2;
        const lastEdge = next[next.length - 1]!.edge;
        const relation: Connection["relation"] =
          depth === 1 ? (lastEdge === "DEFINES" ? "defines" : "references") : "indirect";
        const ruleNames = new Set<string>();
        for (const st of next) {
          for (const side of [st.from, st.to]) if (side.startsWith("rule ")) ruleNames.add(side.slice(5));
        }
        const conn: Connection = {
          doc: docRef(other),
          depth,
          score: Math.round(score * 1000) / 1000,
          relation,
          path: next,
          touched: describeNode(start),
          rules: [...ruleNames].sort(),
          severity: "LOW",
          rationale: "",
        };
        const key = other.path ?? otherId;
        found.set(key, [...(found.get(key) ?? []), conn]);
      } else if (next.length < 2) {
        visit(otherId, next, new Set([...visited, otherId]));
      }
    }
  };
  visit(start.id, [], new Set([start.id]));

  // A doc can be reached by several paths. Keep the strongest path for display, but a rule
  // reached on any path still counts: it is the reason a plain reference becomes HIGH.
  const out: Connection[] = [];
  for (const paths of found.values()) {
    const top = [...paths].sort((a, b) => b.score - a.score || a.path.length - b.path.length)[0]!;
    const rules = [...new Set(paths.flatMap((p) => p.rules))].sort();
    const constrained = paths.some((p) => p.path.some((s) => s.edge === "CONSTRAINED_BY"));
    const merged: Connection = { ...top, rules };
    const sev = heuristicSeverity({ ...merged, constrained });
    merged.severity = sev.severity;
    merged.rationale = sev.rationale;
    out.push(merged);
  }
  return out;
}

/**
 * Rule-based severity used when no LLM judgment is available (and as the baseline the
 * LLM pass starts from): constraints and definitions weigh toward HIGH.
 */
export function heuristicSeverity(c: Pick<Connection, "path" | "relation" | "depth" | "rules"> & { constrained?: boolean }): { severity: Severity; rationale: string } {
  const viaRule = c.constrained ?? c.path.some((s) => s.edge === "CONSTRAINED_BY");
  if (viaRule) {
    return { severity: "HIGH", rationale: `A rule that constrains the touched node lives in this doc and may need updating: ${c.rules.join("; ") || "see path"}.` };
  }
  if (c.relation === "defines") {
    return { severity: "HIGH", rationale: "This doc is the source of truth for the touched node, so the change edits its definition." };
  }
  if (c.relation === "references") {
    return { severity: "MEDIUM", rationale: "This doc depends on the touched node but does not define it." };
  }
  if (c.path.some((s) => s.edge === "RELATES_TO")) {
    return { severity: "MEDIUM", rationale: "This doc is connected through a related entity." };
  }
  return { severity: "LOW", rationale: "Only indirectly connected, via an attribute or entity it shares." };
}

const SEV_RANK: Record<Severity, number> = { HIGH: 3, MEDIUM: 2, LOW: 1 };

export function compareConnections(a: Connection, b: Connection): number {
  return SEV_RANK[b.severity] - SEV_RANK[a.severity] || b.score - a.score || a.doc.path.localeCompare(b.doc.path);
}

export function impactFor(project: Project, name: string): ImpactReport {
  const matches = matchNodes(project, name, 3);
  const exact = matches.filter((m) => m.how !== "text");
  const touched = exact.length ? [exact[0]!] : matches;
  if (touched.length === 0) {
    return { query: name, matched: [], summary: `No entity, attribute, or rule matched "${name}".`, severity: null, connections: [], truncated: 0, rulesToReview: [] };
  }

  const merged = new Map<string, Connection>();
  for (const m of touched) {
    for (const c of traverse(project, m.node)) {
      const prev = merged.get(c.doc.path);
      if (!prev || c.score > prev.score) merged.set(c.doc.path, c);
    }
  }
  const all = [...merged.values()].sort(compareConnections);
  const connections = all.slice(0, MAX_CONNECTIONS);

  const rulesMap = new Map<string, { description: string; definedIn: Set<string>; appliesTo: Set<string> }>();
  for (const c of all) {
    for (const r of c.rules) {
      const entry = rulesMap.get(r) ?? { description: r, definedIn: new Set(), appliesTo: new Set() };
      entry.definedIn.add(c.doc.path);
      entry.appliesTo.add(c.touched);
      rulesMap.set(r, entry);
    }
  }
  const rulesToReview = [...rulesMap.values()].map((r) => ({
    description: r.description,
    definedIn: [...r.definedIn].sort(),
    appliesTo: [...r.appliesTo].sort(),
  }));

  const report: ImpactReport = {
    query: name,
    matched: touched.map((m) => ({ id: m.node.id, type: m.node.type, name: m.node.name, how: m.how })),
    summary: "",
    severity: null,
    connections,
    truncated: all.length - connections.length,
    rulesToReview,
  };
  finalizeSummary(report, all);
  return report;
}

export function finalizeSummary(report: ImpactReport, all: Connection[] = report.connections): void {
  report.severity = all.length ? all.reduce<Severity>((m, c) => (SEV_RANK[c.severity] > SEV_RANK[m] ? c.severity : m), "LOW") : null;
  const total = all.length + (all === report.connections ? report.truncated : 0);
  report.summary = all.length
    ? `${report.severity} severity: ${total} doc${total === 1 ? "" : "s"} affected, ${report.rulesToReview.length} rule${report.rulesToReview.length === 1 ? "" : "s"} need review`
    : "No connected docs found.";
}
