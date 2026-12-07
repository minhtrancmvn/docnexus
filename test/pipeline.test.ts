import { promises as fs } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { buildProject, entityCandidates, initProject, nextDocs, reindexFolder, submitExtractions } from "../src/indexer.js";
import { computeFolderHash, loadFolder } from "../src/loader.js";
import { inferMetadata, parseDoc } from "../src/parser.js";
import { normalizeName } from "../src/resolve.js";
import { files, readJson, readRegistry } from "../src/store.js";
import type { GraphFile, MetaFile } from "../src/types.js";
import { agentIndex, extractionFor, FIXTURE, tempCopy, tempHome } from "./helpers.js";

beforeEach(() => {
  tempHome();
});

const SPEC = "business-requirements/01-specifications";
const PROFILE = `${SPEC}/01-web-app/03-users/01-walker-profile.md`;
const SIGN_IN = `${SPEC}/02-mobile-app/01-authentication/01-sign-in.md`;
const ACCEPT = `${SPEC}/02-mobile-app/02-jobs/01-accept-job.md`;
const VARIANT = `${SPEC}/02-mobile-app/02-jobs/02.01-job-variant.md`;

describe("loader and parser", () => {
  it("honors .docnexusignore and sorts paths", async () => {
    const { docs, ignoredCount } = await loadFolder(FIXTURE);
    expect(docs.some((d) => d.path.includes("_drafts"))).toBe(false);
    expect(docs).toHaveLength(4);
    expect(ignoredCount).toBe(1);
  });

  it("skips READMEs, agent files and hidden folders by default; .docnexusignore can bring one back", async () => {
    const root = tempCopy();
    const dir = path.join(root, "business-requirements");
    await fs.mkdir(path.join(dir, ".github"), { recursive: true });
    await fs.writeFile(path.join(root, "README.md"), "# Readme");
    await fs.writeFile(path.join(dir, "CLAUDE.md"), "# Notes");
    await fs.writeFile(path.join(dir, "Readme.md"), "# Mixed case");
    await fs.writeFile(path.join(dir, ".github", "pr.md"), "# Template");
    const { docs } = await loadFolder(root);
    expect(docs).toHaveLength(4);

    await fs.appendFile(path.join(root, ".docnexusignore"), "\n!README.md\n");
    const again = await loadFolder(root);
    expect(again.docs.map((d) => d.path)).toContain("README.md");
  });

  it("folder hash changes with content", async () => {
    const { docs } = await loadFolder(FIXTURE);
    const changed = docs.map((d, i) => (i === 0 ? { ...d, sha1: "x" } : d));
    expect(computeFolderHash(changed)).not.toBe(computeFolderHash(docs));
  });

  it("resolves links, flags broken ones, collects images and tables", async () => {
    const { docs } = await loadFolder(FIXTURE);
    const known = new Set(docs.map((d) => d.path));
    const p = parseDoc(docs.find((d) => d.path === SIGN_IN)!, known);
    expect(p.title).toBe("Sign in as a Walker");
    expect(p.links).toEqual([PROFILE]);
    expect(p.tableHints[0]).toContain("email | string");
    const accept = parseDoc(docs.find((d) => d.path === ACCEPT)!, known);
    expect(accept.brokenLinks).toHaveLength(1);
    expect(accept.images[0]).toMatch(/accept\.png$/);
  });

  it("infers platform, feature area and flow group", () => {
    const m = inferMetadata(`${SPEC}/02-mobile-app/01-authentication/02.01-sign-in.md`, "T");
    expect(m.platform).toBe("mobile-app");
    expect(m.featureArea).toBe("authentication");
    expect(m.flowGroup).toMatch(/\/02$/);
    expect(inferMetadata("a/b.md", "T").platform).toBe("shared");
  });

  it("normalizes entity names", () => {
    expect(normalizeName("The User Profiles")).toBe("user_profile");
    expect(normalizeName("Walkers")).toBe("walker");
    expect(normalizeName("Address")).toBe("address");
    expect(normalizeName("Companies")).toBe("company");
  });
});

describe("agent-driven indexing", () => {
  it("registers a folder and reports every doc as pending", async () => {
    const root = tempCopy();
    const r = await reindexFolder(root);
    expect(r).toMatchObject({ built: false, docs: 4, pending: 4, cached: 0, ignored: 1 });
    expect((await readRegistry())[0]!.path).toBe(path.resolve(root));
  });

  it("hands out docs with content and sha1, respecting limit and skip", async () => {
    const root = tempCopy();
    const a = await nextDocs(root, { limit: 2 });
    expect(a.docs).toHaveLength(2);
    expect(a.pending).toBe(4);
    expect(a.docs[0]!.content.length).toBeGreaterThan(0);
    expect(a.docs[0]!.sha1).toMatch(/^[0-9a-f]{40}$/);
    const b = await nextDocs(root, { limit: 10, skip: [a.docs[0]!.path] });
    expect(b.docs.map((d) => d.path)).not.toContain(a.docs[0]!.path);
  });

  it("validates submissions: bad shape, unknown path, stale sha1", async () => {
    const root = tempCopy();
    const [doc] = (await nextDocs(root, { limit: 1 })).docs;
    const r = await submitExtractions(root, [
      { path: doc!.path, sha1: doc!.sha1, extraction: { docType: "nonsense" } },
      { path: "nope.md", extraction: extractionFor("x") },
      { path: doc!.path, sha1: "0".repeat(40), extraction: extractionFor(doc!.path) },
    ]);
    expect(r.accepted).toEqual([]);
    expect(r.rejected.map((x) => x.error)).toEqual([
      expect.stringContaining("Invalid extraction at docType"),
      expect.stringContaining("Not an indexed doc"),
      expect.stringContaining("changed since"),
    ]);
    expect(r.pending).toBe(4);

    const ok = await submitExtractions(root, [{ path: doc!.path, sha1: doc!.sha1, extraction: extractionFor(doc!.path) }]);
    expect(ok).toMatchObject({ accepted: [doc!.path], pending: 3 });
  });

  it("builds the expected graph", async () => {
    const root = tempCopy();
    const res = await agentIndex(root);
    expect(res.pendingDocs).toEqual([]);
    const graph = (await readJson<GraphFile>(files.graph(root)))!;
    const ids = new Set(graph.nodes.map((n) => n.id));

    // "Walkers" and "Walker" collapse into one entity automatically.
    expect(graph.nodes.filter((n) => n.type === "entity").map((n) => n.id).sort()).toEqual(["entity:job", "entity:walker"]);
    const has = (type: string, source: string, target: string) =>
      graph.edges.some((e) => e.type === type && e.source === source && e.target === target);
    expect(has("DEFINES", `doc:${PROFILE}`, "entity:walker")).toBe(true);
    expect(has("REFERENCES", `doc:${SIGN_IN}`, "entity:walker")).toBe(true);
    expect(has("LINKS_TO", `doc:${SIGN_IN}`, `doc:${PROFILE}`)).toBe(true);
    expect(has("HAS_ATTRIBUTE", "entity:walker", "attr:walker.email")).toBe(true);
    expect(has("RELATES_TO", "entity:walker", "entity:job")).toBe(true);

    const emailEdges = graph.edges.filter((e) => e.target === "attr:walker.email" && (e.type === "DEFINES" || e.type === "REFERENCES"));
    expect(emailEdges).toHaveLength(2);
    expect(graph.nodes.find((n) => n.id === "attr:walker.email")!.constraints).toEqual(["required", "unique"]);
    expect(graph.edges.some((e) => e.type === "CONSTRAINED_BY" && e.source === "attr:walker.timeslot")).toBe(true);
    for (const e of graph.edges) {
      expect(ids.has(e.source)).toBe(true);
      expect(ids.has(e.target)).toBe(true);
    }
    const meta = (await readJson<MetaFile>(files.meta(root)))!;
    expect(meta.counts.docs).toBe(4);
  });

  it("is incremental: only changed docs become pending", async () => {
    const root = tempCopy();
    await agentIndex(root);
    const same = await reindexFolder(root);
    expect(same).toMatchObject({ built: true, pending: 0, next: "Index is up to date." });

    await fs.appendFile(path.join(root, VARIANT), "\nchanged\n");
    const changed = await reindexFolder(root);
    expect(changed).toMatchObject({ pending: 1, cached: 3 });
    expect((await nextDocs(root)).docs.map((d) => d.path)).toEqual([VARIANT]);

    const forced = await reindexFolder(root, { force: true });
    expect(forced.pending).toBe(4);
  });

  it("builds with unextracted docs as document-only nodes", async () => {
    const root = tempCopy();
    const res = await agentIndex(root, { skip: [ACCEPT] });
    expect(res.pendingDocs).toEqual([ACCEPT]);
    const graph = (await readJson<GraphFile>(files.graph(root)))!;
    expect(graph.nodes.filter((n) => n.type === "document")).toHaveLength(4);
    expect(graph.edges.some((e) => e.source === `doc:${ACCEPT}`)).toBe(false);
    expect((await readJson<MetaFile>(files.meta(root)))!.extractionErrors).toHaveLength(1);
  });

  it("lists entity candidates for the agent to judge", async () => {
    const root = tempCopy();
    await reindexFolder(root);
    for (const d of (await nextDocs(root, { limit: 10 })).docs) {
      await submitExtractions(root, [{ path: d.path, sha1: d.sha1, extraction: extractionFor(d.path) }]);
    }
    const c = await entityCandidates(root);
    expect(c.pending).toBe(0);
    const walker = c.entities.find((e) => e.key === "walker")!;
    expect(walker.spellings).toEqual(["Walker", "Walkers"]);
    expect(walker.attributes).toContain("timeslot");
    expect(c.normalizationMerges.map((m) => m.canonical)).toContain("Walker");
  });

  it("applies agent merges and deletions, persists them, and warns on unknown names", async () => {
    const root = tempCopy();
    await agentIndex(root, {
      build: { merges: [{ canonical: "Walker", aliases: ["Job", "Ghost"], reason: "test" }], deletedEntities: ["Nothing"] },
    });
    let graph = (await readJson<GraphFile>(files.graph(root)))!;
    expect(graph.nodes.filter((n) => n.type === "entity")).toHaveLength(1);

    // Rebuild with no args reuses the stored decisions.
    const again = await buildProject(root);
    expect(again.warnings).toEqual(expect.arrayContaining([expect.stringContaining('"Ghost"'), expect.stringContaining('"Nothing"')]));
    graph = (await readJson<GraphFile>(files.graph(root)))!;
    expect(graph.nodes.filter((n) => n.type === "entity")).toHaveLength(1);

    // An explicit empty list clears them.
    await buildProject(root, { merges: [], deletedEntities: [] });
    graph = (await readJson<GraphFile>(files.graph(root)))!;
    expect(graph.nodes.filter((n) => n.type === "entity")).toHaveLength(2);

    await buildProject(root, { deletedEntities: ["Job"] });
    graph = (await readJson<GraphFile>(files.graph(root)))!;
    expect(graph.nodes.map((n) => n.id)).not.toContain("entity:job");
    expect(graph.nodes.map((n) => n.id)).not.toContain("attr:job.status");
  });

  it("applies role overrides per doc", async () => {
    const root = tempCopy();
    await agentIndex(root, { build: { roleOverrides: { [`${VARIANT}::Job`]: "defines" } } });
    const graph = (await readJson<GraphFile>(files.graph(root)))!;
    expect(graph.edges.some((e) => e.type === "DEFINES" && e.source === `doc:${VARIANT}` && e.target === "entity:job")).toBe(true);
  });

  it("refuses to build while a live lock is held and reclaims dead locks", async () => {
    const root = tempCopy();
    await reindexFolder(root);
    await fs.writeFile(files.lock(root), JSON.stringify({ pid: process.pid, startedAt: "now" }));
    await expect(buildProject(root)).rejects.toThrow(/already running/);
    await fs.writeFile(files.lock(root), JSON.stringify({ pid: 999999, startedAt: "then" }));
    await expect(buildProject(root)).resolves.toBeDefined();
  });

  it("writes the managed context block only when asked", async () => {
    const a = tempCopy();
    await agentIndex(a);
    await expect(fs.stat(path.join(a, "AGENTS.md"))).rejects.toThrow();
    const res = await buildProject(a, { writeContextFiles: true });
    expect(res.contextFiles.sort()).toEqual(["AGENTS.md", "CLAUDE.md"]);
    expect(await fs.readFile(path.join(a, "AGENTS.md"), "utf8")).toContain("prd_impact");
    // Generated files are not indexed on the next scan.
    expect((await reindexFolder(a)).docs).toBe(4);
  });

  it("init registers, writes the context block, and tells the user what to ask", async () => {
    const root = tempCopy();
    const r = await initProject(root);
    expect(r).toMatchObject({ built: false, docs: 4, pending: 4 });
    expect(r.contextFiles.sort()).toEqual(["AGENTS.md", "CLAUDE.md"]);
    expect(r.prompt).toContain(path.resolve(root));
    // Running it again changes nothing.
    expect((await initProject(root)).contextFiles).toEqual([]);
    expect((await initProject(tempCopy(), { contextFiles: false })).contextFiles).toEqual([]);
  });

  it("init on a folder with no markdown fails with a clear error", async () => {
    const empty = await fs.mkdtemp(path.join((await import("node:os")).tmpdir(), "empty-"));
    await expect(initProject(empty)).rejects.toThrow(/No markdown files/);
  });
});
