import {
  compareConnections,
  docsFor,
  traverse,
  type Connection,
  type DocRef,
  type Project,
  type Severity,
} from "./engine.js";
import { sha1 } from "./loader.js";
import { parseDoc } from "./parser.js";
import { normalizeAttr, normalizeName } from "./resolve.js";
import { weaklyRelated } from "./tfidf.js";
import { ExtractionSchema, type Extraction, type GraphNode } from "./types.js";

export interface AnalyzeInput {
  /** Markdown of the new or modified PRD. */
  text: string;
  /** Where the PRD lives (relative to the project folder). Excluded from results if it is already indexed. */
  path?: string;
  /** The agent's own extraction of the draft (same shape as prd_submit_extractions). Without it, known names are scanned for. */
  extraction?: unknown;
}

export type DraftConnection = Connection & { sharedWith: string[] };

export interface AnalyzeReport {
  /** How the draft's entities were found: from the agent's extraction, or by scanning for known names. */
  method: "extraction" | "name-scan";
  touched: { id: string; type: string; name: string }[];
  /** Entities named in the draft that aren't in the graph (new concepts, or extraction noise). */
  unmatched: string[];
  directlyReferenced: { doc: DocRef; connection?: DraftConnection }[];
  entityConnections: DraftConnection[];
  sharedDefinitions: { entity: string; definedIn: DocRef[]; attributes: string[]; referencedIn: string[] }[];
  weaklyRelated: { path: string; title: string; score: number }[];
  severity: Severity | null;
  summary: string;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Keyless fallback: find known entity names and `Entity.attr` mentions in the text. */
export function scanForNames(project: Project, text: string): { nodes: GraphNode[] } {
  const g = project.graph;
  const nodes = new Map<string, GraphNode>();
  g.forEachNode((id, n) => {
    if (n.type !== "entity") return;
    const names = [n.name, ...(n.aliases ?? [])];
    const hit = names.some((name) => new RegExp(`(^|[^A-Za-z0-9_])${escapeRe(name)}s?(?![A-Za-z0-9_])`, "i").test(text));
    if (!hit) return;
    nodes.set(id, n);
    g.forEachOutEdge(id, (_k, a, _s, target) => {
      if (a.type !== "HAS_ATTRIBUTE") return;
      const attr = g.getNodeAttributes(target);
      const short = attr.name.slice(n.name.length + 1);
      const words = escapeRe(short).replace(/_/g, "[ _]");
      if (new RegExp(`(^|[^A-Za-z0-9])${words}(?![A-Za-z0-9])`, "i").test(text)) nodes.set(target, attr);
    });
  });
  return { nodes: [...nodes.values()] };
}

function matchExtraction(project: Project, ex: Extraction): { nodes: GraphNode[]; unmatched: string[] } {
  const g = project.graph;
  const nodes = new Map<string, GraphNode>();
  const unmatched = new Set<string>();
  const addEntity = (raw: string): string | null => {
    const id = project.aliasIndex.get(normalizeName(raw));
    if (id) nodes.set(id, g.getNodeAttributes(id));
    else unmatched.add(raw);
    return id ?? null;
  };
  for (const e of ex.entities) {
    const id = addEntity(e.name);
    if (!id) continue;
    for (const a of e.attributes) {
      const attrId = `attr:${id.slice("entity:".length)}.${normalizeAttr(a.name)}`;
      if (g.hasNode(attrId)) nodes.set(attrId, g.getNodeAttributes(attrId));
    }
  }
  for (const r of ex.relationships) {
    addEntity(r.from);
    addEntity(r.to);
  }
  return { nodes: [...nodes.values()], unmatched: [...unmatched].sort() };
}

export async function analyzeDraft(project: Project, input: AnalyzeInput): Promise<AnalyzeReport> {
  const g = project.graph;
  const draftPath = input.path ?? "draft.md";
  const known = new Set<string>();
  g.forEachNode((_id, n) => {
    if (n.type === "document" && n.path) known.add(n.path);
  });

  // 1 + 2. Extract from the draft and match to the graph.
  let method: AnalyzeReport["method"] = "name-scan";
  let touchedNodes: GraphNode[];
  let unmatched: string[] = [];
  const doc = { path: draftPath, content: input.text, sha1: sha1(input.text) };
  const parsed = parseDoc(doc, known);
  const supplied = input.extraction === undefined ? null : ExtractionSchema.safeParse(input.extraction);
  if (input.extraction !== undefined && !supplied?.success) {
    const issue = supplied && !supplied.success ? supplied.error.issues[0] : undefined;
    throw new Error(`Invalid extraction at ${issue?.path.join(".") || "(root)"}: ${issue?.message}`);
  }
  if (supplied?.success) {
    const m = matchExtraction(project, supplied.data);
    touchedNodes = m.nodes;
    unmatched = m.unmatched;
    method = "extraction";
  } else {
    touchedNodes = scanForNames(project, input.text).nodes;
  }

  // 3. Traverse from each touched node, merging per doc.
  const byDoc = new Map<string, DraftConnection>();
  for (const node of touchedNodes) {
    for (const c of traverse(project, node)) {
      if (c.doc.path === input.path) continue;
      const prev = byDoc.get(c.doc.path);
      if (!prev) {
        byDoc.set(c.doc.path, { ...c, sharedWith: [node.name] });
        continue;
      }
      const sharedWith = prev.sharedWith.includes(node.name) ? prev.sharedWith : [...prev.sharedWith, node.name];
      const better = sevRank(c.severity) - sevRank(prev.severity) || c.score - prev.score;
      byDoc.set(c.doc.path, { ...(better > 0 ? c : prev), rules: [...new Set([...prev.rules, ...c.rules])].sort(), sharedWith });
    }
  }
  const all = [...byDoc.values()];

  all.sort(compareConnections);

  // 4. Explicit links.
  const linked = new Set(parsed.links.filter((p) => p !== input.path));
  const directlyReferenced = [...linked].sort().map((p) => ({
    doc: docRefOf(project, p),
    ...(byDoc.has(p) ? { connection: byDoc.get(p)! } : {}),
  }));
  const entityConnections = all.filter((c) => !linked.has(c.doc.path));

  // Shared definitions for touched entities.
  const sharedDefinitions = touchedNodes
    .filter((n) => n.type === "entity")
    .map((n) => {
      const attributes: string[] = [];
      g.forEachOutEdge(n.id, (_k, a, _s, t) => {
        if (a.type === "HAS_ATTRIBUTE") attributes.push(g.getNodeAttributes(t).name.slice(n.name.length + 1));
      });
      return {
        entity: n.name,
        definedIn: docsFor(project, n.id, "DEFINES"),
        attributes: attributes.sort(),
        referencedIn: docsFor(project, n.id, "REFERENCES").map((d) => d.path),
      };
    })
    .filter((d) => d.definedIn.length > 0);

  // 5. Text fallback, excluding everything already surfaced.
  const surfaced = new Set<string>([...linked, ...all.map((c) => c.doc.path)]);
  if (input.path) surfaced.add(input.path);
  const weak = await weaklyRelated(project, input.text, surfaced, 5);

  const severity = all.reduce<Severity | null>((m, c) => (m === null || sevRank(c.severity) > sevRank(m) ? c.severity : m), null);
  const rules = new Set(all.flatMap((c) => c.rules));
  return {
    method,
    touched: touchedNodes.map((n) => ({ id: n.id, type: n.type, name: n.name })),
    unmatched,
    directlyReferenced,
    entityConnections,
    sharedDefinitions,
    weaklyRelated: weak,
    severity,
    summary: all.length
      ? `${severity} severity: ${all.length} doc${all.length === 1 ? "" : "s"} connected through ${touchedNodes.length} touched node${touchedNodes.length === 1 ? "" : "s"}, ${rules.size} rule${rules.size === 1 ? "" : "s"} to review`
      : touchedNodes.length
        ? "The draft touches known nodes but no other docs connect to them."
        : "The draft does not touch any entity in the graph.",
  };
}

const sevRank = (s: Severity) => ({ LOW: 1, MEDIUM: 2, HIGH: 3 })[s];

function docRefOf(project: Project, p: string): DocRef {
  const id = `doc:${p}`;
  const n = project.graph.hasNode(id) ? project.graph.getNodeAttributes(id) : null;
  return { path: p, title: n?.title ?? p, platform: n?.platform, featureArea: n?.featureArea, docType: n?.docType };
}
