import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DOCNEXUS_DIR, sha1 } from "./loader.js";

export function projectDir(root: string): string {
  return path.join(path.resolve(root), DOCNEXUS_DIR);
}

export const files = {
  graph: (root: string) => path.join(projectDir(root), "graph.json"),
  meta: (root: string) => path.join(projectDir(root), "meta.json"),
  decisions: (root: string) => path.join(projectDir(root), "decisions.json"),
  baseline: (root: string) => path.join(projectDir(root), "baseline.json"),
  exports: (root: string) => path.join(projectDir(root), "exports"),
  lock: (root: string) => path.join(projectDir(root), "index.lock"),
  extractionCache: (root: string) => path.join(projectDir(root), "extraction-cache"),
};

export async function readJson<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await fs.readFile(file, "utf8")) as T;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error(`Could not read ${file}: ${(err as Error).message}`);
  }
}

/** Write to `<file>.tmp` then rename into place, so readers never see a partial file. */
export async function writeJsonAtomic(file: string, data: unknown): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(data, null, 2) + "\n", "utf8");
  await fs.rename(tmp, file);
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Take the single-writer lock for a project. A second indexer that finds a live
 * lock gets an error; a lock left behind by a dead process is reclaimed.
 */
export async function acquireLock(root: string): Promise<() => Promise<void>> {
  const lockFile = files.lock(root);
  await fs.mkdir(projectDir(root), { recursive: true });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const handle = await fs.open(lockFile, "wx");
      await handle.writeFile(JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }));
      await handle.close();
      return async () => {
        await fs.rm(lockFile, { force: true });
      };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      const held = await readJson<{ pid?: number; startedAt?: string }>(lockFile).catch(() => null);
      if (held?.pid && pidAlive(held.pid)) {
        throw new Error(
          `Another indexer (pid ${held.pid}, started ${held.startedAt ?? "unknown"}) is already running on this folder. ` +
            `Wait for it to finish, or delete ${lockFile} if you are sure it is dead.`,
        );
      }
      await fs.rm(lockFile, { force: true });
    }
  }
  throw new Error(`Could not acquire ${lockFile}`);
}

// ---- Global registry ------------------------------------------------------

export interface RegistryEntry {
  name: string;
  path: string;
  indexedAt: string;
  folderHash: string;
}

export function globalHome(): string {
  return process.env.DOCNEXUS_HOME ?? path.join(os.homedir(), ".docnexus");
}

export function registryFile(): string {
  return path.join(globalHome(), "registry.json");
}

export async function readRegistry(): Promise<RegistryEntry[]> {
  return (await readJson<RegistryEntry[]>(registryFile())) ?? [];
}

export async function registerProject(
  root: string,
  info: { indexedAt: string; folderHash: string },
): Promise<RegistryEntry> {
  const abs = path.resolve(root);
  const entries = await readRegistry();
  const existing = entries.find((e) => e.path === abs);
  let name = existing?.name ?? path.basename(abs);
  if (!existing && entries.some((e) => e.name === name)) {
    name = `${name}-${sha1(abs).slice(0, 6)}`;
  }
  const entry: RegistryEntry = { name, path: abs, ...info };
  const next = entries.filter((e) => e.path !== abs);
  next.push(entry);
  next.sort((a, b) => a.name.localeCompare(b.name));
  await writeJsonAtomic(registryFile(), next);
  return entry;
}
