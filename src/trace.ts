import { describeNode, matchNodes, type Match, type PathStep, type Project } from "./engine.js";
import type { EdgeType, GraphNode } from "./types.js";

/**
 * Shortest connection between two nodes. Edges are walked in both directions. Domain edges are
 * cheaper than document edges, so "Walker relates to Job" beats "both appear in the same PRD",
 * but a shared PRD still counts as a connection when nothing better exists.
 */
const COST: Record<EdgeType, number> = {
  RELATES_TO: 1,
  HAS_ATTRIBUTE: 1,
  CONSTRAINED_BY: 1,
  DEFINES: 1.5,
  REFERENCES: 1.5,
  LINKS_TO: 2,
};

export interface TraceResult {
  from: { id: string; type: string; name: string } | null;
  to: { id: string; type: string; name: string } | null;
  found: boolean;
  hops: number;
  path: PathStep[];
  /** Documents the path passes through. */
  docs: string[];
  /** Set when an endpoint name matched several nodes by text; the best match was used. */
  ambiguous?: { from?: string[]; to?: string[] };
  message: string;
}

const brief = (n: GraphNode) => ({ id: n.id, type: n.type, name: n.name });

function pick(project: Project, name: string): { match: Match | null; others: string[] } {
  const matches = matchNodes(project, name, 4);
  const [first, ...rest] = matches;
  return { match: first ?? null, others: first?.how === "text" ? rest.map((m) => `${m.node.type} ${m.node.name}`) : [] };
}

export function tracePath(project: Project, fromName: string, toName: string, opts: { maxHops?: number } = {}): TraceResult {
  const g = project.graph;
  const maxHops = opts.maxHops ?? 6;
  const a = pick(project, fromName);
  const b = pick(project, toName);
  const ambiguous = a.others.length || b.others.length ? { ...(a.others.length ? { from: a.others } : {}), ...(b.others.length ? { to: b.others } : {}) } : undefined;
  const base = { from: a.match ? brief(a.match.node) : null, to: b.match ? brief(b.match.node) : null, ...(ambiguous ? { ambiguous } : {}) };
  if (!a.match || !b.match) {
    const missing = [!a.match ? `"${fromName}"` : "", !b.match ? `"${toName}"` : ""].filter(Boolean).join(" and ");
    return { ...base, found: false, hops: 0, path: [], docs: [], message: `Nothing in the graph matches ${missing}.` };
  }
  const start = a.match.node.id;
  const goal = b.match.node.id;
  if (start === goal) return { ...base, found: true, hops: 0, path: [], docs: [], message: "Both names resolve to the same node." };

  // Dijkstra with a hop cap. Graphs here are small (thousands of nodes), so a sorted frontier is fine.
  interface Entry {
    cost: number;
    hops: number;
    node: string;
  }
  const best = new Map<string, { cost: number; hops: number; prev: string | null; edge: { type: EdgeType; out: boolean } | null }>();
  best.set(start, { cost: 0, hops: 0, prev: null, edge: null });
  const frontier: Entry[] = [{ cost: 0, hops: 0, node: start }];
  const done = new Set<string>();

  while (frontier.length) {
    frontier.sort((x, y) => x.cost - y.cost || x.hops - y.hops || x.node.localeCompare(y.node));
    const cur = frontier.shift()!;
    if (done.has(cur.node)) continue;
    done.add(cur.node);
    if (cur.node === goal) break;
    if (cur.hops >= maxHops) continue;
    const edges: { key: string; source: string; target: string; type: EdgeType }[] = [];
    g.forEachEdge(cur.node, (key, attrs, source, target) => edges.push({ key, source, target, type: attrs.type }));
    edges.sort((x, y) => x.key.localeCompare(y.key));
    for (const e of edges) {
      const out = e.source === cur.node;
      const next = out ? e.target : e.source;
      if (done.has(next)) continue;
      const cost = cur.cost + COST[e.type];
      const prev = best.get(next);
      if (!prev || cost < prev.cost) {
        best.set(next, { cost, hops: cur.hops + 1, prev: cur.node, edge: { type: e.type, out } });
        frontier.push({ cost, hops: cur.hops + 1, node: next });
      }
    }
  }

  if (!best.has(goal) || !done.has(goal)) {
    return { ...base, found: false, hops: 0, path: [], docs: [], message: `No connection within ${maxHops} hops.` };
  }

  const steps: PathStep[] = [];
  for (let n = goal; n !== start; ) {
    const info = best.get(n)!;
    const prev = info.prev!;
    steps.unshift({
      from: describeNode(g.getNodeAttributes(prev)),
      edge: info.edge!.type,
      to: describeNode(g.getNodeAttributes(n)),
      direction: info.edge!.out ? "out" : "in",
    });
    n = prev;
  }
  const docs = [...new Set(steps.flatMap((s) => [s.from, s.to]).filter((x) => x.startsWith("doc ")).map((x) => x.slice(4)))];
  return {
    ...base,
    found: true,
    hops: steps.length,
    path: steps,
    docs,
    message: `${a.match.node.name} reaches ${b.match.node.name} in ${steps.length} hop${steps.length === 1 ? "" : "s"}${docs.length ? `, through ${docs.length} PRD${docs.length === 1 ? "" : "s"}` : ""}.`,
  };
}
