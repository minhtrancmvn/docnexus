import type { Extraction, MergeProposal } from "./types.js";

/** Normalize an entity name to a comparison key: "The User Profiles" -> "user_profile". */
export function normalizeName(name: string): string {
  let s = name.trim().toLowerCase().replace(/^(the|a|an)\s+/, "");
  s = s.replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  const parts = s.split("_");
  const last = parts[parts.length - 1] ?? "";
  parts[parts.length - 1] = singular(last);
  return parts.join("_");
}

function singular(word: string): string {
  if (word.length <= 3) return word;
  if (word.endsWith("ies")) return word.slice(0, -3) + "y";
  if (/(ss|us|is)$/.test(word)) return word;
  if (/(ches|shes|xes|sses|zes)$/.test(word)) return word.slice(0, -2);
  if (word.endsWith("s")) return word.slice(0, -1);
  return word;
}

/** Attribute keys keep the author's word forms: only case and separators are normalized. */
export function normalizeAttr(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

export interface EntityObservation {
  raw: string;
  attributes: string[];
}

/** Every entity name seen across extractions, with raw spellings and attributes. */
export function collectEntityNames(extractions: Map<string, Extraction>): Map<string, EntityObservation[]> {
  const byKey = new Map<string, EntityObservation[]>();
  const add = (raw: string, attributes: string[]) => {
    const key = normalizeName(raw);
    if (!key) return;
    const list = byKey.get(key) ?? [];
    list.push({ raw: raw.trim(), attributes });
    byKey.set(key, list);
  };
  for (const ex of extractions.values()) {
    for (const e of ex.entities) add(e.name, e.attributes.map((a) => a.name));
    for (const r of ex.relationships) {
      add(r.from, []);
      add(r.to, []);
    }
  }
  return byKey;
}

/** Most common raw spelling, ties broken by shorter then alphabetical. */
export function displayName(observations: EntityObservation[]): string {
  const counts = new Map<string, number>();
  for (const o of observations) counts.set(o.raw, (counts.get(o.raw) ?? 0) + 1);
  return [...counts.entries()].sort(
    (a, b) => b[1] - a[1] || a[0].length - b[0].length || a[0].localeCompare(b[0]),
  )[0]![0];
}

/** Deterministic merges: different spellings that normalize to one key ("User", "Users"). */
export function normalizationMerges(names: Map<string, EntityObservation[]>): MergeProposal[] {
  const out: MergeProposal[] = [];
  for (const [, obs] of names) {
    const spellings = [...new Set(obs.map((o) => o.raw))];
    if (spellings.length < 2) continue;
    const canonical = displayName(obs);
    out.push({
      canonical,
      aliases: spellings.filter((s) => s !== canonical).sort(),
      source: "normalization",
      approved: true,
      reason: "Same name after normalizing case, articles, and plurals",
    });
  }
  return out.sort((a, b) => a.canonical.localeCompare(b.canonical));
}

/**
 * Build the key -> canonical key map from approved merges (union-find, canonical side wins).
 * Unapproved merges are ignored.
 */
export function buildKeyMap(merges: MergeProposal[], allKeys: Iterable<string>): Map<string, string> {
  const parent = new Map<string, string>();
  for (const k of allKeys) parent.set(k, k);
  const find = (k: string): string => {
    let root = k;
    while ((parent.get(root) ?? root) !== root) root = parent.get(root)!;
    parent.set(k, root);
    return root;
  };
  for (const m of merges) {
    if (!m.approved) continue;
    const target = find(normalizeName(m.canonical));
    for (const alias of m.aliases) {
      const a = find(normalizeName(alias));
      if (a !== target && parent.has(a) && parent.has(target)) parent.set(a, target);
    }
  }
  const out = new Map<string, string>();
  for (const k of parent.keys()) out.set(k, find(k));
  return out;
}
