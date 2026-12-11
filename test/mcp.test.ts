import { promises as fs } from "node:fs";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkStaleness, impactFor, loadProject, resolveEntry } from "../src/engine.js";
import { createMcpServer } from "../src/mcp.js";
import { agentIndex, extractionFor, tempCopy, tempHome } from "./helpers.js";

const SPEC = "business-requirements/01-specifications";
const PROFILE = `${SPEC}/01-web-app/03-users/01-walker-profile.md`;
const VARIANT = `${SPEC}/02-mobile-app/02-jobs/02.01-job-variant.md`;

let root: string;
let closers: (() => void)[] = [];

beforeEach(async () => {
  tempHome();
  root = tempCopy();
  await agentIndex(root);
});
afterEach(() => {
  closers.forEach((c) => c());
  closers = [];
});

async function connect() {
  const { server, close } = createMcpServer();
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  closers.push(close, () => void client.close());
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const res = (await client.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
    const t = res.content[0]!.text;
    return { isError: res.isError, text: t, json: () => JSON.parse(t) };
  };
  return { client, call };
}

describe("engine", () => {
  it("impact on Walker.timeslot reaches the rule and its docs", async () => {
    const p = await loadProject(await resolveEntry());
    const report = impactFor(p, "Walker.timeslot");
    expect(report.matched[0]!.id).toBe("attr:walker.timeslot");
    const paths = report.connections.map((c) => c.doc.path);
    expect(paths.some((x) => x.endsWith("01-walker-profile.md"))).toBe(true);
    expect(paths.some((x) => x.endsWith("01-accept-job.md"))).toBe(true);
    expect(report.rulesToReview.map((r) => r.description)).toContain("Timeslots must not overlap");
    expect(report.severity).toBe("HIGH");
    expect(report.connections[0]!.severity).toBe("HIGH");
  });

  it("finds a project by a symlinked path", async () => {
    const link = `${root}-link`;
    await fs.symlink(root, link);
    expect((await resolveEntry(link)).path).toBe((await resolveEntry()).path);
    await fs.rm(link);
  });

  it("matches aliases and plurals", async () => {
    const p = await loadProject(await resolveEntry());
    expect(impactFor(p, "walkers").matched[0]!.id).toBe("entity:walker");
  });

  it("reports staleness when a doc changes", async () => {
    const p = await loadProject(await resolveEntry());
    expect((await checkStaleness(p)).stale).toBe(false);
    await fs.appendFile(path.join(root, VARIANT), "\nnew\n");
    expect(await checkStaleness(p)).toMatchObject({ stale: true, changed: 1, added: 0, removed: 0 });
  });
});

describe("MCP server", () => {
  it("advertises instructions, tools and resources", async () => {
    const { client } = await connect();
    expect(client.getInstructions()).toContain("prd_next_docs");
    const tools = (await client.listTools()).tools.map((t) => t.name).sort();
    expect(tools).toEqual([
      "prd_analyze", "prd_build_graph", "prd_check", "prd_context", "prd_detect_changes", "prd_entity_candidates", "prd_export",
      "prd_impact", "prd_index_status", "prd_list_projects", "prd_next_docs", "prd_query", "prd_reindex", "prd_submit_extractions",
      "prd_trace",
    ]);
    const projects = JSON.parse((await client.readResource({ uri: "docnexus://projects" })).contents[0]!.text as string);
    const name = projects[0].name;
    const ctx = JSON.parse((await client.readResource({ uri: `docnexus://project/${name}/context` })).contents[0]!.text as string);
    expect(ctx.counts.docs).toBe(4);
    const ents = JSON.parse((await client.readResource({ uri: `docnexus://project/${name}/entities` })).contents[0]!.text as string);
    expect(ents.map((e: { name: string }) => e.name).sort()).toEqual(["Job", "Walker"]);
  });

  it("an agent can index a fresh folder end to end through tools only", async () => {
    const fresh = tempCopy();
    const { call } = await connect();
    const first = (await call("prd_reindex", { path: fresh })).json();
    expect(first).toMatchObject({ built: false, docs: 4, pending: 4 });

    // The project exists but has no graph yet: queries explain what to do.
    const early = await call("prd_impact", { entity_name: "Walker", project: first.project });
    expect(early.isError).toBe(true);
    expect(early.text).toMatch(/no graph yet/);
    expect((await call("prd_index_status", { project: first.project })).json()).toMatchObject({ built: false, pending: 4 });

    for (;;) {
      const batch = (await call("prd_next_docs", { project: first.project, limit: 2 })).json();
      expect(batch.instructions).toContain("applies_to");
      if (!batch.docs.length) break;
      const sub = (
        await call("prd_submit_extractions", {
          project: first.project,
          extractions: batch.docs.map((d: { path: string; sha1: string }) => ({ path: d.path, sha1: d.sha1, extraction: extractionFor(d.path) })),
        })
      ).json();
      expect(sub.rejected).toEqual([]);
    }
    const cands = (await call("prd_entity_candidates", { project: first.project })).json();
    expect(cands.entities.map((e: { name: string }) => e.name)).toEqual(["Job", "Walker"]);
    const built = (await call("prd_build_graph", { project: first.project })).json();
    expect(built.counts.docs).toBe(4);
    const impact = (await call("prd_impact", { entity_name: "Walker.timeslot", project: first.project })).json();
    expect(impact.severity).toBe("HIGH");
  });

  it("reports schema problems in submissions back to the agent", async () => {
    const { call } = await connect();
    const bad = await call("prd_submit_extractions", { project: undefined, extractions: [{ path: PROFILE, extraction: { docType: "flow", entities: [{ name: "" }] } }] });
    // Two projects would be ambiguous; here there is one, so this reaches validation.
    expect(bad.json().rejected[0].error).toMatch(/Invalid extraction/);
  });

  it("serves impact with snippets and a severity guide, plus context, query and status", async () => {
    const { call } = await connect();
    const impact = (await call("prd_impact", { entity_name: "Walker.timeslot" })).json();
    expect(impact.summary).toMatch(/^HIGH severity: \d+ docs? affected, 1 rule/);
    expect(impact.severityGuide).toContain("LOW");
    expect(impact.connections.some((c: { snippet?: string }) => c.snippet?.toLowerCase().includes("timeslot"))).toBe(true);
    expect(impact.stale).toBeUndefined();

    const ctx = (await call("prd_context", { name: "Walker" })).json();
    expect(ctx.node.type).toBe("entity");
    expect(ctx.attributes.map((a: { name: string }) => a.name)).toContain("Walker.email");
    expect(ctx.definedIn.length).toBe(1);

    expect((await call("prd_query", { query: "timeslots overlap" })).json().results[0].type).toBe("rule");

    const status = (await call("prd_index_status")).json();
    expect(status).toMatchObject({ built: true, pending: 0, stale: false });
    expect(status.counts.docs).toBe(4);
  });

  it("surfaces weakly related docs from TF-IDF", async () => {
    const { call } = await connect();
    const q = (await call("prd_query", { query: "variant of accept job" })).json();
    const all = [...q.weaklyRelated.map((w: { path: string }) => w.path), ...q.results.map((r: { path?: string }) => r.path)];
    expect(all.some((p) => p?.endsWith("02.01-job-variant.md"))).toBe(true);
  });

  it("flags stale after an edit; reindex makes only that doc pending; rebuild clears it", async () => {
    const { call } = await connect();
    await fs.appendFile(path.join(root, PROFILE), "\nedited\n");
    const stale = (await call("prd_index_status")).json();
    expect(stale).toMatchObject({ stale: true, pending: 1 });
    expect(stale.staleDocs.changed).toBe(1);

    expect((await call("prd_reindex")).json()).toMatchObject({ pending: 1, cached: 3, built: true });
    const batch = (await call("prd_next_docs")).json();
    expect(batch.docs.map((d: { path: string }) => d.path)).toEqual([PROFILE]);
    await call("prd_submit_extractions", { extractions: [{ path: PROFILE, sha1: batch.docs[0].sha1, extraction: extractionFor(PROFILE) }] });
    await call("prd_build_graph");
    expect((await call("prd_index_status")).json().stale).toBe(false);
  });

  it("returns actionable errors", async () => {
    const { call } = await connect();
    const bad = await call("prd_impact", { entity_name: "x", project: "nope" });
    expect(bad.isError).toBe(true);
    expect(bad.text).toMatch(/Unknown project/);
    expect((await call("prd_impact", { entity_name: "Zzzzqx" })).json().connections).toEqual([]);
  });

  it("requires project when several are registered", async () => {
    await agentIndex(tempCopy());
    const { call } = await connect();
    const res = await call("prd_impact", { entity_name: "Walker" });
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/Multiple projects/);
    expect((await call("prd_list_projects")).json().projects).toHaveLength(2);
  });

  it("serves prd_check, prd_export, prd_trace and prd_detect_changes", async () => {
    const { call } = await connect();
    const check = (await call("prd_check")).json();
    expect(check.summary.errors).toBe(1);
    expect(check.kinds["broken-link"]).toMatch(/links to a markdown file/);
    expect((await call("prd_check", { min_level: "error" })).json().findings.every((f: { level: string }) => f.level === "error")).toBe(true);

    const erd = (await call("prd_export", { format: "erd", write: true })).json();
    expect(erd.content.startsWith("erDiagram")).toBe(true);
    expect(erd.written.map((f: string) => path.basename(f)).sort()).toEqual(["erd.md", "erd.mmd"]);
    await expect(fs.stat(path.join(root, ".docnexus", "exports", "erd.mmd"))).resolves.toBeDefined();
    const dict = (await call("prd_export", { format: "dictionary", entities: ["Job"] })).json();
    expect(dict.content).toContain("## Job");
    expect(dict.content).not.toContain("## Walker");
    expect((await call("prd_export", { format: "pdf" })).isError).toBe(true);

    const trace = (await call("prd_trace", { from: "Walker", to: "Job" })).json();
    expect(trace).toMatchObject({ found: true, hops: 1 });

    expect((await call("prd_detect_changes")).json().summary).toMatch(/No PRDs changed/);
    await fs.appendFile(path.join(root, PROFILE), "\nEdited.\n");
    await call("prd_reindex");
    const batch = (await call("prd_next_docs")).json();
    const edited = { docType: "definition", entities: [{ name: "Walker", role: "defines", attributes: [{ name: "kyc_status", type: "enum" }, { name: "timeslot", type: "string" }] }] };
    await call("prd_submit_extractions", { extractions: [{ path: PROFILE, sha1: batch.docs[0].sha1, extraction: edited }] });
    const changes = (await call("prd_detect_changes")).json();
    expect(changes.severity).toBe("HIGH");
    expect(changes.severityGuide).toContain("HIGH");
    expect(changes.affected.some((a: { snippet?: string }) => typeof a.snippet === "string")).toBe(true);
  });
});
