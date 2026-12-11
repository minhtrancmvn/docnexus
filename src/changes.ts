import { normalizeType } from "./check.js";
import { docsFor, traverse, type Connection, type DocRef, type PathStep, type Project, type Severity } from "./engine.js";
import { attrId as attrNodeId, entityId, ruleId } from "./graph.js";
import { loadBaseline, loadDecisions, resolveModel, scanFolder, type ResolvedModel } from "./indexer.js";
import { normalizeAttr } from "./resolve.js";
import { tokenize } from "./tfidf.js";
import type { Extraction } from "./types.js";

/**
 * Semantic diff between the extractions the last build used (the baseline) and the current
 * extractions, then impact of each change on other PRDs. Deterministic: the agent supplies the
 * extractions through prd_submit_extractions; this only compares them.
 */

export type DocStatus = "modified" | "added" | "removed" | "moved";

export interface Change {
  kind: "entity" | "attribute" | "rule" | "relationship";
  change: "added" | "removed" | "changed";
  subject: string;
  field?: "role" | "type" | "constraints" | "text";
  before?: unknown;
  after?: unknown;
}

export interface DocChanges {
  path: string;
  status: DocStatus;
  /** For moved docs: the old path. */
  from?: string;
  /** True when the baseline had no extraction for this doc, so everything in it reads as added. */
  baselineMissing?: boolean;
  changes: Change[];
}

export interface AffectedDoc {
  doc: DocRef;
  severity: Severity;
  rationale: string;
  /** The changes that reach this doc. */
  via: string[];
  path: PathStep[];
  rules: string[];
  /** This doc is itself one of the changed docs. */
  alsoChanged: boolean;
}

export interface ChangeReport {
  baseline: { indexedAt: string } | null;
  summary: string;
  severity: Severity | null;
  /** Changed or added docs whose new version has not been extracted yet. */
  pending: string[];
  docs: DocChanges[];
  affected: AffectedDoc[];
  truncated: number;
  next: string;
}

// ---- Normalized view of one extraction ---------------------------------------

interface Facts {
  entities: Map<string, { name: string; role: "defines" | "references" }>;
  attributes: Map<string, { entityKey: string; attrKey: string; name: string; type: string | null; rawType?: string; constraints: string[] }>;
  rules: Map<string, { description: string; appliesTo: string[] }>;
  relationships: Map<string, { from: string; to: string; label: string }>;
}

const normRule = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
const normConstraint = (c: string) => c.trim().toLowerCase().replace(/\s+/g, " ");

function facts(ex: Extraction | null, docPath: string, model: ResolvedModel): Facts {
  const f: Facts = { entities: new Map(), attributes: new Map(), rules: new Map(), relationships: new Map() };
  if (!ex) return f;
  const deleted = new Set(model.deletedEntities);
  const keyOf = (raw: string) => {
    const k = model.rootOf(raw);
    return k && !deleted.has(k) ? k : null;
  };
  const role = (key: string, r: "defines" | "references") => model.roleOverrides[`${docPath}::${key}`] ?? r;

  for (const e of ex.entities) {
    const key = keyOf(e.name);
    if (!key) continue;
    const prev = f.entities.get(key);
    const r = role(key, e.role);
    f.entities.set(key, { name: prev?.name ?? e.name.trim(), role: prev?.role === "defines" ? "defines" : r });
    for (const a of e.attributes) {
      const attrKey = normalizeAttr(a.name);
      if (!attrKey) continue;
      f.attributes.set(`${key}.${attrKey}`, {
        entityKey: key,
        attrKey,
        name: `${e.name.trim()}.${a.name.trim()}`,
        type: normalizeType(a.type),
        rawType: a.type,
        constraints: [...new Set(a.constraints.map(normConstraint).filter(Boolean))].sort(),
      });
    }
  }
  for (const r of ex.relationships) {
    const from = keyOf(r.from);
    const to = keyOf(r.to);
    if (!from || !to || from === to) continue;
    if (!f.entities.has(from)) f.entities.set(from, { name: r.from.trim(), role: role(from, "references") });
    if (!f.entities.has(to)) f.entities.set(to, { name: r.to.trim(), role: role(to, "references") });
    f.relationships.set(`${from}->${to}`, { from: r.from.trim(), to: r.to.trim(), label: r.description.trim() });
  }
  for (const r of ex.rules) {
    const appliesTo = r.applies_to
      .map((t) => {
        const [entityPart, ...rest] = t.split(".");
        const key = keyOf(entityPart ?? "");
        return key ? (rest.length ? `${key}.${normalizeAttr(rest.join("."))}` : key) : null;
      })
      .filter((x): x is string => x !== null)
      .sort();
    f.rules.set(normRule(r.description), { description: r.description.trim(), appliesTo });
  }
  return f;
}

const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

function jaccard(a: string, b: string): number {
  const x = new Set(tokenize(a));
  const y = new Set(tokenize(b));
  if (x.size === 0 && y.size === 0) return 1;
  let inter = 0;
  for (const t of x) if (y.has(t)) inter++;
  return inter / (x.size + y.size - inter);
}

/** Changes, each tagged with the graph node to traverse from (if the baseline graph has one). */
interface TaggedChange extends Change {
  nodeId?: string;
  /** For additive changes: the owning entity, so docs using it are told about the new field or rule. */
  ownerId?: string;
  required?: boolean;
}

function diffFacts(before: Facts, after: Facts): TaggedChange[] {
  const out: TaggedChange[] = [];

  for (const [key, b] of before.entities) {
    const a = after.entities.get(key);
    if (!a) out.push({ kind: "entity", change: "removed", subject: b.name, nodeId: entityId(key) });
    else if (a.role !== b.role) out.push({ kind: "entity", change: "changed", subject: b.name, field: "role", before: b.role, after: a.role, nodeId: entityId(key) });
  }
  for (const [key, a] of after.entities) {
    if (!before.entities.has(key)) out.push({ kind: "entity", change: "added", subject: a.name, ownerId: entityId(key) });
  }

  for (const [key, b] of before.attributes) {
    const a = after.attributes.get(key);
    const nodeId = attrNodeId(b.entityKey, b.attrKey);
    if (!a) {
      out.push({ kind: "attribute", change: "removed", subject: b.name, nodeId });
      continue;
    }
    if (a.type && b.type && a.type !== b.type) out.push({ kind: "attribute", change: "changed", subject: b.name, field: "type", before: b.rawType, after: a.rawType, nodeId });
    if (!sameList(a.constraints, b.constraints)) out.push({ kind: "attribute", change: "changed", subject: b.name, field: "constraints", before: b.constraints, after: a.constraints, nodeId });
  }
  for (const [key, a] of after.attributes) {
    if (before.attributes.has(key)) continue;
    out.push({ kind: "attribute", change: "added", subject: a.name, ownerId: entityId(a.entityKey), required: a.constraints.some((c) => /\b(required|mandatory|not null)\b/.test(c)) });
  }

  // Rules: exact text match first, then pair a removed rule with an added one that reads alike.
  const removed = [...before.rules.entries()].filter(([k]) => !after.rules.has(k));
  const added = [...after.rules.entries()].filter(([k]) => !before.rules.has(k));
  const usedAdded = new Set<string>();
  for (const [, b] of removed) {
    let bestKey: string | null = null;
    let bestScore = 0;
    for (const [k, a] of added) {
      if (usedAdded.has(k)) continue;
      const score = jaccard(b.description, a.description) + (sameList(a.appliesTo, b.appliesTo) && a.appliesTo.length ? 0.2 : 0);
      if (score > bestScore) {
        bestScore = score;
        bestKey = k;
      }
    }
    if (bestKey && bestScore >= 0.5) {
      usedAdded.add(bestKey);
      out.push({ kind: "rule", change: "changed", subject: b.description, field: "text", before: b.description, after: after.rules.get(bestKey)!.description, nodeId: ruleId(b.description) });
    } else {
      out.push({ kind: "rule", change: "removed", subject: b.description, nodeId: ruleId(b.description) });
    }
  }
  for (const [k, a] of added) {
    if (usedAdded.has(k)) continue;
    const owner = a.appliesTo[0]?.split(".")[0];
    out.push({ kind: "rule", change: "added", subject: a.description, ...(owner ? { ownerId: entityId(owner) } : {}) });
  }

  for (const [key, b] of before.relationships) {
    if (!after.relationships.has(key)) out.push({ kind: "relationship", change: "removed", subject: `${b.from} → ${b.to}${b.label ? ` (${b.label})` : ""}` });
  }
  for (const [key, a] of after.relationships) {
    if (!before.relationships.has(key)) out.push({ kind: "relationship", change: "added", subject: `${a.from} → ${a.to}${a.label ? ` (${a.label})` : ""}` });
  }
  return out;
}

// ---- Report -------------------------------------------------------------------

const SEV: Record<Severity, number> = { LOW: 1, MEDIUM: 2, HIGH: 3 };
const MAX_AFFECTED = 30;

export async function detectChanges(project: Project): Promise<ChangeReport> {
  const root = project.entry.path;
  const baseline = await loadBaseline(root);
  if (!baseline) {
    return { baseline: null, summary: "No baseline: build the graph first.", severity: null, pending: [], docs: [], affected: [], truncated: 0, next: "Call prd_build_graph." };
  }
  const scan = await scanFolder(root);
  const currentSha = new Map(scan.docs.map((d) => [d.path, d.sha1]));

  // One resolver over both versions, so a name maps to the same entity on each side.
  const union = new Map<string, Extraction>();
  for (const [p, d] of Object.entries(baseline.docs)) if (d.extraction) union.set(`base:${p}`, d.extraction);
  for (const [p, ex] of scan.extractions) union.set(`cur:${p}`, ex);
  const model = resolveModel(union, await loadDecisions(root));

  const removedPaths = Object.keys(baseline.docs).filter((p) => !currentSha.has(p));
  const addedPaths = scan.docs.map((d) => d.path).filter((p) => !(p in baseline.docs));
  const shaToRemoved = new Map(removedPaths.map((p) => [baseline.docs[p]!.sha1, p]));

  const pending: string[] = [];
  const docs: DocChanges[] = [];
  const tagged: { doc: string; change: TaggedChange }[] = [];
  const record = (entry: DocChanges, changes: TaggedChange[]) => {
    entry.changes = changes.map(({ nodeId: _n, ownerId: _o, required: _r, ...c }) => c);
    docs.push(entry);
    for (const c of changes) tagged.push({ doc: entry.path, change: c });
  };

  const movedFrom = new Set<string>();
  for (const p of addedPaths) {
    const old = shaToRemoved.get(currentSha.get(p)!);
    if (old && !movedFrom.has(old)) {
      movedFrom.add(old);
      docs.push({ path: p, status: "moved", from: old, changes: [] });
      continue;
    }
    const ex = scan.extractions.get(p);
    if (!ex) {
      pending.push(p);
      docs.push({ path: p, status: "added", changes: [] });
      continue;
    }
    record({ path: p, status: "added", changes: [] }, diffFacts(facts(null, p, model), facts(ex, p, model)));
  }

  for (const p of removedPaths) {
    if (movedFrom.has(p)) continue;
    record({ path: p, status: "removed", changes: [] }, diffFacts(facts(baseline.docs[p]!.extraction, p, model), facts(null, p, model)));
  }

  for (const d of scan.docs) {
    const base = baseline.docs[d.path];
    if (!base || base.sha1 === d.sha1) continue;
    const ex = scan.extractions.get(d.path);
    if (!ex) {
      pending.push(d.path);
      docs.push({ path: d.path, status: "modified", changes: [] });
      continue;
    }
    record(
      { path: d.path, status: "modified", changes: [], ...(base.extraction ? {} : { baselineMissing: true }) },
      diffFacts(facts(base.extraction, d.path, model), facts(ex, d.path, model)),
    );
  }
  docs.sort((a, b) => a.path.localeCompare(b.path));
  pending.sort();

  // Impact of each change, through the baseline graph.
  const g = project.graph;
  const changedDocs = new Set(docs.map((d) => d.path));
  const affected = new Map<string, AffectedDoc>();
  const consider = (via: string, sourceDoc: string, c: Connection, severity: Severity, rationale: string) => {
    if (c.doc.path === sourceDoc) return;
    const prev = affected.get(c.doc.path);
    if (!prev) {
      affected.set(c.doc.path, { doc: c.doc, severity, rationale, via: [via], path: c.path, rules: c.rules, alsoChanged: changedDocs.has(c.doc.path) });
      return;
    }
    if (!prev.via.includes(via)) prev.via.push(via);
    prev.rules = [...new Set([...prev.rules, ...c.rules])].sort();
    if (SEV[severity] > SEV[prev.severity]) Object.assign(prev, { severity, rationale, path: c.path });
  };

  for (const { doc, change } of tagged) {
    const label = `${change.kind} ${change.subject} ${change.change}${change.field ? ` (${change.field})` : ""}`;
    if (change.nodeId && g.hasNode(change.nodeId)) {
      for (const c of traverse(project, g.getNodeAttributes(change.nodeId))) {
        if (change.change === "removed" && c.depth === 1 && c.relation !== "indirect") {
          consider(label, doc, c, "HIGH", `This PRD ${c.relation === "defines" ? "defines" : "uses"} ${change.subject}, which ${doc} removed.`);
        } else {
          consider(label, doc, c, c.severity, c.rationale);
        }
      }
    } else if (change.ownerId && g.hasNode(change.ownerId) && change.change === "added") {
      // Additive: tell the PRDs that use the entity, without traversing further.
      const owner = g.getNodeAttributes(change.ownerId);
      for (const rel of ["DEFINES", "REFERENCES"] as const) {
        for (const ref of docsFor(project, change.ownerId, rel)) {
          const severity: Severity = change.required ? "MEDIUM" : "LOW";
          const conn: Connection = {
            doc: ref,
            depth: 1,
            score: 0.5,
            relation: rel === "DEFINES" ? "defines" : "references",
            path: [{ from: `entity ${owner.name}`, edge: rel, to: `doc ${ref.path}`, direction: "in" }],
            touched: `entity ${owner.name}`,
            rules: [],
            severity,
            rationale: "",
          };
          consider(
            label,
            doc,
            conn,
            severity,
            change.required
              ? `New required ${change.kind} on ${owner.name}; flows in this PRD that create or edit ${owner.name} may need to supply it.`
              : `Additive: new ${change.kind} on ${owner.name}, which this PRD uses.`,
          );
        }
      }
    }
  }

  const all = [...affected.values()].sort(
    (a, b) => SEV[b.severity] - SEV[a.severity] || b.via.length - a.via.length || a.doc.path.localeCompare(b.doc.path),
  );
  const list = all.slice(0, MAX_AFFECTED);
  const severity = all.reduce<Severity | null>((m, a) => (m === null || SEV[a.severity] > SEV[m] ? a.severity : m), null);
  const changeCount = docs.reduce((n, d) => n + d.changes.length, 0);

  const summary =
    docs.length === 0
      ? "No PRDs changed since the last build."
      : `${docs.length} PRD${docs.length === 1 ? "" : "s"} changed${pending.length ? ` (${pending.length} not extracted yet)` : ""}: ${changeCount} semantic change${changeCount === 1 ? "" : "s"}, ${all.length} other PRD${all.length === 1 ? "" : "s"} affected${severity ? `, highest ${severity}` : ""}.`;

  return {
    baseline: { indexedAt: baseline.indexedAt },
    summary,
    severity,
    pending,
    docs,
    affected: list,
    truncated: all.length - list.length,
    next: pending.length
      ? "Extract the pending docs (prd_next_docs, prd_submit_extractions), then call prd_detect_changes again for their semantic changes."
      : docs.length
        ? "Review the affected PRDs (HIGH first). When the changes are accepted, call prd_build_graph to make them the new baseline."
        : "Nothing to review.",
  };
}

