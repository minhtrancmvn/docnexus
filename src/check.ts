import type { Project } from "./engine.js";
import { loadBaseline, loadDecisions, resolveModel } from "./indexer.js";
import { loadFolder } from "./loader.js";
import { parseDoc } from "./parser.js";
import { normalizeAttr } from "./resolve.js";
import type { Extraction } from "./types.js";

/**
 * Structural consistency checks over a built project. Deterministic: no LLM. Graph-level checks
 * read the built graph; per-doc checks (types, constraints, rule targets) read the extractions
 * that build used, so they agree with what queries see. Broken links are read from the current files.
 */

export type CheckLevel = "error" | "warning" | "info";

export const CHECK_KINDS = [
  "broken-link",
  "undefined-entity",
  "multiple-definitions",
  "type-conflict",
  "required-conflict",
  "constraint-variance",
  "unknown-rule-target",
  "unattached-rule",
  "undeclared-attribute",
  "orphan-doc",
  "not-extracted",
] as const;
export type CheckKind = (typeof CHECK_KINDS)[number];

const LEVEL_OF: Record<CheckKind, CheckLevel> = {
  "broken-link": "error",
  "undefined-entity": "warning",
  "multiple-definitions": "warning",
  "type-conflict": "warning",
  "required-conflict": "warning",
  "constraint-variance": "info",
  "unknown-rule-target": "warning",
  "unattached-rule": "warning",
  "undeclared-attribute": "info",
  "orphan-doc": "info",
  "not-extracted": "info",
};

export const CHECK_DESCRIPTIONS: Record<CheckKind, string> = {
  "broken-link": "A PRD links to a markdown file that is not indexed.",
  "undefined-entity": "An entity is referenced but no PRD defines it.",
  "multiple-definitions": "More than one PRD claims to be the source of truth for an entity.",
  "type-conflict": "One attribute has different types in different PRDs.",
  "required-conflict": "One PRD says an attribute is required, another says optional.",
  "constraint-variance": "An attribute's constraints differ between PRDs (judge whether they conflict).",
  "unknown-rule-target": "A rule names an entity that is not in the model, so it is not attached to it.",
  "unattached-rule": "A rule applies to nothing in the model.",
  "undeclared-attribute": "An attribute exists only because a rule mentions it; no PRD lists it as a field.",
  "orphan-doc": "A PRD has no connections to anything in the graph.",
  "not-extracted": "A PRD has no extraction, so it contributes no entities.",
};

export interface Finding {
  kind: CheckKind;
  level: CheckLevel;
  message: string;
  /** The entity, attribute, rule, or doc the finding is about. */
  subject: string;
  docs: string[];
  details?: Record<string, unknown>;
}

export interface CheckReport {
  summary: { errors: number; warnings: number; info: number };
  byKind: Partial<Record<CheckKind, number>>;
  findings: Finding[];
  /** Findings beyond `limit`. Counts in summary/byKind include them. */
  truncated: number;
}

const LEVEL_RANK: Record<CheckLevel, number> = { error: 0, warning: 1, info: 2 };

const TYPE_SYNONYMS: Record<string, string> = {
  str: "string",
  text: "string",
  varchar: "string",
  char: "string",
  int: "number",
  integer: "number",
  float: "number",
  double: "number",
  decimal: "number",
  numeric: "number",
  bool: "boolean",
  timestamp: "datetime",
  "date-time": "datetime",
  enumeration: "enum",
};

export function normalizeType(t: string | undefined): string | null {
  const s = (t ?? "").trim().toLowerCase();
  if (!s || s === "unknown" || s === "any") return null;
  return TYPE_SYNONYMS[s] ?? s;
}

const normConstraint = (c: string) => c.trim().toLowerCase().replace(/\s+/g, " ");
const REQUIRED = /\b(required|mandatory|not null|non-null|must be provided)\b/;
const OPTIONAL = /\b(optional|nullable)\b/;

interface AttrObs {
  doc: string;
  type: string | null;
  rawType?: string;
  constraints: string[];
}

export async function checkProject(
  project: Project,
  opts: { kinds?: CheckKind[]; minLevel?: CheckLevel; limit?: number } = {},
): Promise<CheckReport> {
  const g = project.graph;
  const root = project.entry.path;
  const findings: Finding[] = [];
  const add = (kind: CheckKind, subject: string, message: string, docs: string[], details?: Record<string, unknown>) =>
    findings.push({ kind, level: LEVEL_OF[kind], subject, message, docs: [...new Set(docs)].sort(), ...(details ? { details } : {}) });

  const docPath = (id: string) => g.getNodeAttribute(id, "path") ?? id.replace(/^doc:/, "");
  const inDocs = (id: string, type: "DEFINES" | "REFERENCES") => {
    const out: string[] = [];
    g.forEachInEdge(id, (_k, a, s) => {
      if (a.type === type && g.getNodeAttribute(s, "type") === "document") out.push(docPath(s));
    });
    return out.sort();
  };

  // ---- Graph-level checks -------------------------------------------------
  g.forEachNode((id, n) => {
    if (n.type === "entity") {
      const defs = inDocs(id, "DEFINES");
      const refs = inDocs(id, "REFERENCES");
      if (defs.length === 0) {
        add("undefined-entity", n.name, `${n.name} is referenced by ${refs.length} PRD(s) but no PRD defines it.`, refs);
      } else if (defs.length > 1) {
        add("multiple-definitions", n.name, `${n.name} is defined in ${defs.length} PRDs. Pick one source of truth, or mark the others as references.`, defs);
      }
    } else if (n.type === "attribute") {
      if (inDocs(id, "DEFINES").length + inDocs(id, "REFERENCES").length === 0) {
        const ruleDocs: string[] = [];
        g.forEachOutEdge(id, (_k, a, _s, t) => {
          if (a.type === "CONSTRAINED_BY") ruleDocs.push(...inDocs(t, "DEFINES"));
        });
        add("undeclared-attribute", n.name, `${n.name} is only mentioned by a rule; no PRD lists it as a field.`, ruleDocs);
      }
    } else if (n.type === "rule") {
      let attached = 0;
      g.forEachInEdge(id, (_k, a) => {
        if (a.type === "CONSTRAINED_BY") attached++;
      });
      if (attached === 0) {
        add("unattached-rule", n.description ?? n.name, `Rule "${n.description ?? n.name}" applies to nothing in the model.`, inDocs(id, "DEFINES"));
      }
    } else if (n.type === "document" && g.degree(id) === 0) {
      add("orphan-doc", docPath(id), `${docPath(id)} has no links, entities, or rules.`, [docPath(id)]);
    }
  });

  for (const e of project.meta.extractionErrors ?? []) {
    add("not-extracted", e.path, `${e.path} was not extracted (${e.error}).`, [e.path]);
  }

  // ---- Per-doc checks against the extractions the build used --------------
  const baseline = await loadBaseline(root);
  const extractions = new Map<string, Extraction>();
  for (const [p, d] of Object.entries(baseline?.docs ?? {})) if (d.extraction) extractions.set(p, d.extraction);
  const model = resolveModel(extractions, await loadDecisions(root));
  const deleted = new Set(model.deletedEntities);
  const entityName = (key: string) => (g.hasNode(`entity:${key}`) ? g.getNodeAttribute(`entity:${key}`, "name") : key);

  const attrs = new Map<string, AttrObs[]>();
  for (const [doc, ex] of [...extractions.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    for (const e of ex.entities) {
      const key = model.rootOf(e.name);
      if (!key || deleted.has(key)) continue;
      for (const a of e.attributes) {
        const k = `${key}.${normalizeAttr(a.name)}`;
        const list = attrs.get(k) ?? [];
        list.push({ doc, type: normalizeType(a.type), rawType: a.type, constraints: a.constraints.map(normConstraint).filter(Boolean).sort() });
        attrs.set(k, list);
      }
    }
    for (const rule of ex.rules) {
      for (const target of rule.applies_to) {
        const entityPart = target.split(".")[0] ?? "";
        const key = model.rootOf(entityPart);
        if (key && !deleted.has(key) && g.hasNode(`entity:${key}`)) continue;
        if (key && deleted.has(key)) continue;
        add("unknown-rule-target", `${rule.description} -> ${target}`, `Rule "${rule.description}" names "${target}", which is not an entity in the model.`, [doc], { rule: rule.description, target });
      }
    }
  }

  for (const [k, obs] of [...attrs.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (new Set(obs.map((o) => o.doc)).size < 2) continue;
    const [entityKey, ...rest] = k.split(".");
    const attrId = `attr:${k}`;
    const name = g.hasNode(attrId) ? g.getNodeAttribute(attrId, "name") : `${entityName(entityKey!)}.${rest.join(".")}`;
    const perDoc = obs.map((o) => ({ doc: o.doc, type: o.rawType, constraints: o.constraints }));

    const types = new Set(obs.map((o) => o.type).filter((t): t is string => t !== null));
    if (types.size > 1) {
      add("type-conflict", name, `${name} has different types across PRDs: ${[...types].sort().join(" vs ")}.`, obs.map((o) => o.doc), { perDoc });
    }

    const req = obs.filter((o) => o.constraints.some((c) => REQUIRED.test(c))).map((o) => o.doc);
    const opt = obs.filter((o) => o.constraints.some((c) => OPTIONAL.test(c))).map((o) => o.doc);
    const reqOnly = req.filter((d) => !opt.includes(d));
    const optOnly = opt.filter((d) => !req.includes(d));
    if (reqOnly.length && optOnly.length) {
      add("required-conflict", name, `${name} is required in ${reqOnly.join(", ")} but optional in ${optOnly.join(", ")}.`, [...reqOnly, ...optOnly], { perDoc });
      continue;
    }

    const withConstraints = obs.filter((o) => o.constraints.length > 0);
    const sets = new Set(withConstraints.map((o) => o.constraints.join("|")));
    if (withConstraints.length >= 2 && sets.size > 1) {
      add("constraint-variance", name, `${name} has different constraints across PRDs; check whether they conflict.`, withConstraints.map((o) => o.doc), { perDoc });
    }
  }

  // ---- Broken links, from the current files ------------------------------
  const { docs } = await loadFolder(root);
  const known = new Set(docs.map((d) => d.path));
  for (const d of docs) {
    for (const target of parseDoc(d, known).brokenLinks) {
      add("broken-link", `${d.path} -> ${target}`, `${d.path} links to ${target}, which is missing or not indexed.`, [d.path], { target });
    }
  }

  // ---- Filter, sort, summarize -------------------------------------------
  const kinds = opts.kinds?.length ? new Set(opts.kinds) : null;
  const min = LEVEL_RANK[opts.minLevel ?? "info"];
  const kept = findings
    .filter((f) => (!kinds || kinds.has(f.kind)) && LEVEL_RANK[f.level] <= min)
    .sort((a, b) => LEVEL_RANK[a.level] - LEVEL_RANK[b.level] || a.kind.localeCompare(b.kind) || a.subject.localeCompare(b.subject));

  const summary = { errors: 0, warnings: 0, info: 0 };
  const byKind: CheckReport["byKind"] = {};
  for (const f of kept) {
    summary[f.level === "error" ? "errors" : f.level === "warning" ? "warnings" : "info"]++;
    byKind[f.kind] = (byKind[f.kind] ?? 0) + 1;
  }
  const limit = opts.limit ?? 100;
  return { summary, byKind, findings: kept.slice(0, limit), truncated: Math.max(0, kept.length - limit) };
}
