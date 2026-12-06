import path from "node:path";
import { files, readJson, writeJsonAtomic } from "./store.js";
import type { GraphNode, LoadedDoc } from "./types.js";

const STOPWORDS = new Set(
  "the a an of to for and or in on is are be with by from that this it as at not if then than so but can will must should may all any each when which who what where".split(" "),
);

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 1 && !STOPWORDS.has(t));
}

export interface TfidfIndex {
  version: 1;
  idf: Record<string, number>;
  /** doc path -> L2-normalized sparse tf-idf vector (top terms only). */
  docs: Record<string, Record<string, number>>;
}

const TOP_TERMS = 150;

function weigh(tokens: string[], idf: Record<string, number>): Record<string, number> {
  const tf = new Map<string, number>();
  for (const t of tokens) tf.set(t, (tf.get(t) ?? 0) + 1);
  const vec: [string, number][] = [];
  for (const [t, c] of tf) {
    const w = idf[t];
    if (w !== undefined) vec.push([t, (1 + Math.log(c)) * w]);
  }
  vec.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const top = vec.slice(0, TOP_TERMS);
  const norm = Math.sqrt(top.reduce((s, [, w]) => s + w * w, 0)) || 1;
  return Object.fromEntries(top.map(([t, w]) => [t, w / norm]));
}

export function buildTfidf(docs: Pick<LoadedDoc, "path" | "content">[]): TfidfIndex {
  const tokenized = docs.map((d) => ({ path: d.path, tokens: tokenize(d.content) }));
  const df = new Map<string, number>();
  for (const d of tokenized) for (const t of new Set(d.tokens)) df.set(t, (df.get(t) ?? 0) + 1);
  const n = docs.length;
  const idf: Record<string, number> = {};
  for (const [t, c] of [...df.entries()].sort((a, b) => a[0].localeCompare(b[0]))) idf[t] = Math.log((n + 1) / (c + 1)) + 1;
  const out: TfidfIndex["docs"] = {};
  for (const d of tokenized) out[d.path] = weigh(d.tokens, idf);
  return { version: 1, idf, docs: out };
}

export async function writeTfidf(root: string, index: TfidfIndex): Promise<void> {
  await writeJsonAtomic(path.join(path.dirname(files.graph(root)), "tfidf.json"), index);
}

export function rank(index: TfidfIndex, text: string, exclude: Set<string>, limit: number): { path: string; score: number }[] {
  const q = weigh(tokenize(text), index.idf);
  const out: { path: string; score: number }[] = [];
  for (const [p, vec] of Object.entries(index.docs)) {
    if (exclude.has(p)) continue;
    let dot = 0;
    for (const [t, w] of Object.entries(q)) dot += w * (vec[t] ?? 0);
    if (dot > 0.05) out.push({ path: p, score: Math.round(dot * 1000) / 1000 });
  }
  return out.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path)).slice(0, limit);
}

const loaded = new Map<string, { indexedAt: string; index: TfidfIndex }>();

/** Docs similar to `text` that the graph did not already surface. */
export async function weaklyRelated(
  project: { entry: { path: string; indexedAt: string }; graph: { getNodeAttributes(id: string): GraphNode; hasNode(id: string): boolean } },
  text: string,
  exclude: Set<string>,
  limit = 5,
): Promise<{ path: string; title: string; score: number }[]> {
  const key = project.entry.path;
  let cached = loaded.get(key);
  if (!cached || cached.indexedAt !== project.entry.indexedAt) {
    const index = await readJson<TfidfIndex>(path.join(path.dirname(files.graph(key)), "tfidf.json"));
    if (!index) return [];
    cached = { indexedAt: project.entry.indexedAt, index };
    loaded.set(key, cached);
  }
  return rank(cached.index, text, exclude, limit).map((r) => {
    const id = `doc:${r.path}`;
    return { path: r.path, title: project.graph.hasNode(id) ? (project.graph.getNodeAttributes(id).title ?? r.path) : r.path, score: r.score };
  });
}
