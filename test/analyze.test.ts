import { beforeEach, describe, expect, it } from "vitest";
import { analyzeDraft, scanForNames } from "../src/analyze.js";
import { loadProject, resolveEntry } from "../src/engine.js";
import { agentIndex, tempCopy, tempHome } from "./helpers.js";

beforeEach(async () => {
  tempHome();
  await agentIndex(tempCopy());
});

const draft = `# Walker scheduling change

Change Walker.timeslot from 30-minute to 60-minute blocks. A Walker still accepts a Job.
See [profile](business-requirements/01-specifications/01-web-app/03-users/01-walker-profile.md).
`;

describe("analyzeDraft", () => {
  it("name-scan finds entities and attributes with no extraction", async () => {
    const p = await loadProject(await resolveEntry());
    expect(scanForNames(p, draft).nodes.map((n) => n.id).sort()).toEqual(["attr:walker.timeslot", "entity:job", "entity:walker"]);
  });

  it("sections results and dedupes directly linked docs", async () => {
    const p = await loadProject(await resolveEntry());
    const r = await analyzeDraft(p, { text: draft });
    expect(r.method).toBe("name-scan");
    expect(r.severity).toBe("HIGH");
    expect(r.directlyReferenced.map((d) => d.doc.path)).toEqual([expect.stringContaining("01-walker-profile.md")]);
    expect(r.directlyReferenced[0]!.connection).toBeDefined();
    expect(r.entityConnections.some((c) => c.doc.path.endsWith("01-walker-profile.md"))).toBe(false);
    expect(r.entityConnections.some((c) => c.doc.path.endsWith("01-accept-job.md"))).toBe(true);
    expect(r.sharedDefinitions.map((d) => d.entity).sort()).toEqual(["Job", "Walker"]);
    expect(r.sharedDefinitions.find((d) => d.entity === "Walker")!.attributes).toContain("timeslot");
  });

  it("uses the agent's extraction when given and reports unknown entities", async () => {
    const p = await loadProject(await resolveEntry());
    const extraction = {
      docType: "specification",
      entities: [
        { name: "Walker", role: "references", attributes: [{ name: "timeslot" }] },
        { name: "Invoice", role: "defines", attributes: [] },
      ],
    };
    const r = await analyzeDraft(p, { text: draft, extraction });
    expect(r.method).toBe("extraction");
    expect(r.unmatched).toEqual(["Invoice"]);
    expect(r.touched.map((t) => t.id).sort()).toEqual(["attr:walker.timeslot", "entity:walker"]);
  });

  it("rejects a malformed extraction instead of silently scanning", async () => {
    const p = await loadProject(await resolveEntry());
    await expect(analyzeDraft(p, { text: draft, extraction: { docType: "bogus" } })).rejects.toThrow(/Invalid extraction/);
  });

  it("reports a draft that touches nothing", async () => {
    const p = await loadProject(await resolveEntry());
    const r = await analyzeDraft(p, { text: "# Billing\nInvoices are monthly." });
    expect(r.touched).toEqual([]);
    expect(r.summary).toMatch(/does not touch/);
  });
});
