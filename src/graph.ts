import { MultiDirectedGraph } from "graphology";
import { sha1 } from "./loader.js";
import { buildKeyMap, collectEntityNames, displayName, normalizeAttr, normalizeName } from "./resolve.js";
import {
  SCHEMA_VERSION,
  type DocMetadata,
  type EdgeType,
  type Extraction,
  type GraphEdge,
  type GraphFile,
  type GraphNode,
  type LoadedDoc,
  type MergeProposal,
  type ParsedDoc,
} from "./types.js";

export interface BuildInput {
  docs: LoadedDoc[];
  parsed: Map<string, ParsedDoc>;
  metadata: Map<string, DocMetadata>;
  extractions: Map<string, Extraction>;
  merges: MergeProposal[];
  /** Entity keys (post-merge canonical keys) removed during review. */
  deletedEntities?: string[];
  /** Keyed `${docPath}::${entityKey}`. */
  roleOverrides?: Record<string, "defines" | "references">;
}

export const docId = (p: string) => `doc:${p}`;
export const entityId = (key: string) => `entity:${key}`;
export const attrId = (entityKey: string, attrKey: string) => `attr:${entityKey}.${attrKey}`;
export const ruleId = (description: string) =>
  `rule:${sha1(description.trim().toLowerCase().replace(/\s+/g, " ")).slice(0, 10)}`;

export type Graphology = MultiDirectedGraph<GraphNode, Omit<GraphEdge, "source" | "target">>;

/** Assemble the domain graph from extractions. Pure and deterministic for a given input. */
export function buildGraph(input: BuildInput): Graphology {
  const g: Graphology = new MultiDirectedGraph();
  const deleted = new Set(input.deletedEntities ?? []);

  const names = collectEntityNames(input.extractions);
  const keyMap = buildKeyMap(input.merges, names.keys());
  const rootOf = (raw: string): string | null => {
    const k = normalizeName(raw);
    const root = keyMap.get(k) ?? k;
    return root && !deleted.has(root) ? root : null;
  };

  // Group raw spellings under each canonical key.
  const groupObs = new Map<string, { raw: string; attributes: string[] }[]>();
  for (const [key, obs] of names) {
    const root = keyMap.get(key) ?? key;
    groupObs.set(root, [...(groupObs.get(root) ?? []), ...obs]);
  }

  const addNode = (node: GraphNode) => {
    if (!g.hasNode(node.id)) g.addNode(node.id, node);
  };
  const addEdge = (source: string, target: string, type: EdgeType, description?: string) => {
    const key = `${type}|${source}|${target}`;
    if (g.hasEdge(key)) {
      if (description) {
        const prev = g.getEdgeAttribute(key, "description") as string | undefined;
        if (!prev) g.setEdgeAttribute(key, "description", description);
        else if (!prev.split("; ").includes(description)) g.setEdgeAttribute(key, "description", `${prev}; ${description}`);
      }
      return;
    }
    g.addEdgeWithKey(key, source, target, description ? { type, description } : { type });
  };

  const ensureEntity = (rootKey: string): string => {
    const id = entityId(rootKey);
    if (!g.hasNode(id)) {
      const obs = groupObs.get(rootKey) ?? [];
      const display = obs.length ? displayName(obs) : rootKey;
      const aliases = [...new Set(obs.map((o) => o.raw))].filter((r) => r !== display).sort();
      addNode({ id, type: "entity", name: display, ...(aliases.length ? { aliases } : {}) });
    }
    return id;
  };

  const ensureAttribute = (rootKey: string, rawName: string, dataType?: string, constraints: string[] = []): string | null => {
    const attrKey = normalizeAttr(rawName);
    if (!attrKey) return null;
    const entity = ensureEntity(rootKey);
    const id = attrId(rootKey, attrKey);
    if (!g.hasNode(id)) {
      const entityName = g.getNodeAttribute(entity, "name");
      addNode({ id, type: "attribute", name: `${entityName}.${rawName.trim()}`, entity, dataType: "unknown", constraints: [] });
      addEdge(entity, id, "HAS_ATTRIBUTE");
    }
    if (dataType && dataType !== "unknown" && g.getNodeAttribute(id, "dataType") === "unknown") {
      g.setNodeAttribute(id, "dataType", dataType);
    }
    if (constraints.length) {
      const merged = new Set([...(g.getNodeAttribute(id, "constraints") ?? []), ...constraints.map((c) => c.trim()).filter(Boolean)]);
      g.setNodeAttribute(id, "constraints", [...merged].sort());
    }
    return id;
  };

  // Document nodes first, so every doc exists even if its extraction failed.
  for (const doc of [...input.docs].sort((a, b) => a.path.localeCompare(b.path))) {
    const parsed = input.parsed.get(doc.path);
    const meta = input.metadata.get(doc.path);
    const ex = input.extractions.get(doc.path);
    addNode({
      id: docId(doc.path),
      type: "document",
      name: meta?.displayTitle ?? doc.path,
      path: doc.path,
      title: parsed?.title ?? doc.path,
      platform: meta?.platform ?? "shared",
      featureArea: meta?.featureArea ?? null,
      flowGroup: meta?.flowGroup ?? null,
      ...(ex ? { docType: ex.docType } : {}),
      ...(parsed?.images.length ? { images: parsed.images } : {}),
    });
  }

  for (const doc of [...input.docs].sort((a, b) => a.path.localeCompare(b.path))) {
    const dId = docId(doc.path);
    for (const target of input.parsed.get(doc.path)?.links ?? []) {
      if (g.hasNode(docId(target))) addEdge(dId, docId(target), "LINKS_TO");
    }

    const ex = input.extractions.get(doc.path);
    if (!ex) continue;

    // First pass: decide this doc's role for each entity (defines beats references).
    const roles = new Map<string, "defines" | "references">();
    for (const e of ex.entities) {
      const root = rootOf(e.name);
      if (!root) continue;
      const role = input.roleOverrides?.[`${doc.path}::${root}`] ?? e.role;
      roles.set(root, roles.get(root) === "defines" ? "defines" : role);
    }
    for (const r of ex.relationships) {
      for (const raw of [r.from, r.to]) {
        const root = rootOf(raw);
        if (root && !roles.has(root)) roles.set(root, input.roleOverrides?.[`${doc.path}::${root}`] ?? "references");
      }
    }

    for (const e of ex.entities) {
      const root = rootOf(e.name);
      if (!root) continue;
      const eId = ensureEntity(root);
      const role = roles.get(root)!;
      for (const a of e.attributes) {
        const aId = ensureAttribute(root, a.name, a.type, a.constraints);
        if (aId) addEdge(dId, aId, role === "defines" ? "DEFINES" : "REFERENCES");
      }
      addEdge(dId, eId, role === "defines" ? "DEFINES" : "REFERENCES");
    }

    for (const [root, role] of roles) {
      addEdge(dId, ensureEntity(root), role === "defines" ? "DEFINES" : "REFERENCES");
    }

    for (const r of ex.relationships) {
      const from = rootOf(r.from);
      const to = rootOf(r.to);
      if (!from || !to || from === to) continue;
      addEdge(ensureEntity(from), ensureEntity(to), "RELATES_TO", r.description.trim() || undefined);
    }

    for (const rule of ex.rules) {
      const rId = ruleId(rule.description);
      addNode({ id: rId, type: "rule", name: rule.description.trim().slice(0, 80), description: rule.description.trim() });
      addEdge(dId, rId, "DEFINES");
      for (const target of rule.applies_to) {
        const [entityPart, ...rest] = target.split(".");
        const root = rootOf(entityPart ?? "");
        // Only attach to entities that exist in the model; don't invent new ones from a rule.
        if (!root || !groupObs.has(root)) continue;
        const attrPart = rest.join(".");
        const tId = attrPart ? ensureAttribute(root, attrPart) : ensureEntity(root);
        if (tId) addEdge(tId, rId, "CONSTRAINED_BY");
      }
    }
  }

  return g;
}

export function toGraphFile(g: Graphology): GraphFile {
  const nodes: GraphNode[] = g.mapNodes((_id, attrs) => attrs).sort((a, b) => a.id.localeCompare(b.id));
  const edges: GraphEdge[] = g
    .mapEdges((_k, attrs, source, target) => ({ source, target, ...attrs }) as GraphEdge)
    .sort((a, b) => `${a.type}|${a.source}|${a.target}`.localeCompare(`${b.type}|${b.source}|${b.target}`));
  return { schemaVersion: SCHEMA_VERSION, nodes, edges };
}

export function fromGraphFile(file: GraphFile): Graphology {
  const g: Graphology = new MultiDirectedGraph();
  for (const n of file.nodes) g.addNode(n.id, n);
  for (const e of file.edges) {
    const { source, target, ...attrs } = e;
    g.addEdgeWithKey(`${e.type}|${source}|${target}`, source, target, attrs);
  }
  return g;
}

export function graphCounts(file: GraphFile) {
  const count = (t: GraphNode["type"]) => file.nodes.filter((n) => n.type === t).length;
  return {
    docs: count("document"),
    entities: count("entity"),
    attributes: count("attribute"),
    rules: count("rule"),
    edges: file.edges.length,
  };
}
