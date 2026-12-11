import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import ignore from "ignore";
import type { LoadedDoc } from "./types.js";

export const DOCNEXUS_DIR = ".docnexus";
/** First line of markdown DocNexus generates (data dictionary, ERD page). Such files are never indexed. */
export const GENERATED_MARKER = "<!-- docnexus:generated -->";
/** Written by DocNexus itself at the folder root; indexing them would feed the tool its own output. */
const GENERATED_ROOT_FILES = new Set(["AGENTS.md", "CLAUDE.md"]);
/**
 * Markdown that is rarely a PRD, skipped at any depth. Applied first, so `.docnexusignore`
 * can bring one back with a negation such as `!README.md`.
 */
export const DEFAULT_IGNORES = [
  "README.md",
  "CHANGELOG.md",
  "CONTRIBUTING.md",
  "CODE_OF_CONDUCT.md",
  "SECURITY.md",
  "LICENSE.md",
  "AGENTS.md",
  "CLAUDE.md",
  "GEMINI.md",
  ".*/", // hidden folders: .github, .kiro, .claude, .cursor, ...
];

const ALWAYS_SKIP_DIRS = new Set([".git", "node_modules", DOCNEXUS_DIR]);

export function sha1(text: string): string {
  return createHash("sha1").update(text).digest("hex");
}

async function readIfExists(file: string): Promise<string | null> {
  try {
    return await fs.readFile(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

export interface LoadResult {
  docs: LoadedDoc[];
  /** Number of .md files skipped by ignore rules. */
  ignoredCount: number;
}

/**
 * Load every `.md` file under `root`, honoring `.gitignore` and `.docnexusignore`
 * at the root (gitignore syntax). Paths are relative with forward slashes, sorted.
 */
export async function loadFolder(root: string): Promise<LoadResult> {
  const absRoot = path.resolve(root);
  const stat = await fs.stat(absRoot).catch(() => null);
  if (!stat?.isDirectory()) {
    throw new Error(`Not a directory: ${absRoot}`);
  }

  const ig = ignore().add(DEFAULT_IGNORES);
  for (const name of [".gitignore", ".docnexusignore"]) {
    const text = await readIfExists(path.join(absRoot, name));
    if (text) ig.add(text);
  }

  const docs: LoadedDoc[] = [];
  let ignoredCount = 0;

  async function walk(dir: string): Promise<void> {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const abs = path.join(dir, entry.name);
      const rel = path.relative(absRoot, abs).split(path.sep).join("/");
      if (entry.isDirectory()) {
        if (ALWAYS_SKIP_DIRS.has(entry.name)) continue;
        if (ig.ignores(rel + "/")) continue;
        await walk(abs);
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) {
        if (GENERATED_ROOT_FILES.has(rel)) continue;
        if (ig.ignores(rel)) {
          ignoredCount++;
          continue;
        }
        const content = await fs.readFile(abs, "utf8");
        if (content.trimStart().startsWith(GENERATED_MARKER)) {
          ignoredCount++;
          continue;
        }
        docs.push({ path: rel, content, sha1: sha1(content) });
      }
    }
  }

  await walk(absRoot);
  docs.sort((a, b) => a.path.localeCompare(b.path));
  return { docs, ignoredCount };
}

/** Hash over the set of indexed doc paths and their content hashes. */
export function computeFolderHash(docs: Pick<LoadedDoc, "path" | "sha1">[]): string {
  const lines = [...docs].sort((a, b) => a.path.localeCompare(b.path)).map((d) => `${d.path}\0${d.sha1}`);
  return sha1(lines.join("\n"));
}

/** Render a file tree for CLI output. */
export function renderTree(paths: string[]): string {
  interface Node {
    children: Map<string, Node>;
    file: boolean;
  }
  const root: Node = { children: new Map(), file: false };
  for (const p of paths) {
    let node = root;
    const parts = p.split("/");
    parts.forEach((part, i) => {
      let child = node.children.get(part);
      if (!child) {
        child = { children: new Map(), file: i === parts.length - 1 };
        node.children.set(part, child);
      }
      node = child;
    });
  }
  const lines: string[] = [];
  function render(node: Node, prefix: string): void {
    const names = [...node.children.keys()];
    names.forEach((name, i) => {
      const last = i === names.length - 1;
      lines.push(`${prefix}${last ? "└── " : "├── "}${name}`);
      render(node.children.get(name)!, prefix + (last ? "    " : "│   "));
    });
  }
  render(root, "");
  return lines.join("\n");
}
