import { promises as fs } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { detectChanges } from "../src/changes.js";
import { checkProject, normalizeType } from "../src/check.js";
import { loadProject, resolveEntry } from "../src/engine.js";
import { dataDictionary, mermaidErd, writeExports } from "../src/export.js";
import { buildProject, nextDocs, reindexFolder, submitExtractions } from "../src/indexer.js";
import { loadFolder } from "../src/loader.js";
import { files } from "../src/store.js";
import { tracePath } from "../src/trace.js";
import { agentIndex, baseExtraction, tempCopy, tempHome } from "./helpers.js";

const SPEC = "business-requirements/01-specifications";
const PROFILE = `${SPEC}/01-web-app/03-users/01-walker-profile.md`;
const SIGN_IN = `${SPEC}/02-mobile-app/01-authentication/01-sign-in.md`;
const ACCEPT = `${SPEC}/02-mobile-app/02-jobs/01-accept-job.md`;
const VARIANT = `${SPEC}/02-mobile-app/02-jobs/02.01-job-variant.md`;

let root: string;
beforeEach(() => {
  tempHome();
  root = tempCopy();
});

const project = async () => loadProject(await resolveEntry());

/** Edit a doc on disk, then submit a new extraction for it, as an agent would after a refresh. */
async function editAndResubmit(rel: string, extraction: unknown): Promise<void> {
  await fs.appendFile(path.join(root, rel), "\nEdited.\n");
  await reindexFolder(root);
  const doc = (await nextDocs(root, { limit: 10 })).docs.find((d) => d.path === rel)!;
  const res = await submitExtractions(root, [{ path: rel, sha1: doc.sha1, extraction }]);
  expect(res.rejected).toEqual([]);
}

describe("prd_check", () => {
  it("finds the fixture's real problems", async () => {
    await agentIndex(root);
    const r = await checkProject(await project());
    const kinds = r.findings.map((f) => f.kind);
    expect(kinds).toContain("broken-link");
    expect(r.summary.errors).toBe(1);
    // email: ["required"] in the profile vs ["required", "unique"] at sign-in.
    const variance = r.findings.find((f) => f.kind === "constraint-variance")!;
    expect(variance.subject).toBe("Walker.email");
    expect(variance.docs).toEqual([PROFILE, SIGN_IN]);
    expect(kinds).not.toContain("undefined-entity");
    // Errors sort first.
    expect(r.findings[0]!.level).toBe("error");
  });

  it("detects conflicts, undefined and doubly defined entities, and bad rule targets", async () => {
    const signIn = baseExtraction("01-sign-in.md");
    signIn.entities = [
      { name: "Walker", role: "references", attributes: [{ name: "email", type: "integer", constraints: ["optional"] }] },
      { name: "Payout", role: "references", attributes: [] },
    ];
    signIn.rules = [
      { description: "Walker must complete KYC before accepting jobs", applies_to: ["Walker.kyc_status"] },
      { description: "Invoices are sent monthly", applies_to: ["Invoice.total"] },
      { description: "Walkers keep a rating above 4", applies_to: ["Walker.rating"] },
    ];
    const variant = baseExtraction("02.01-job-variant.md");
    variant.entities = [{ name: "Job", role: "defines", attributes: [] }];
    await agentIndex(root, { extractions: { "01-sign-in.md": signIn, "02.01-job-variant.md": variant } });

    const r = await checkProject(await project());
    const by = (k: string) => r.findings.filter((f) => f.kind === k);
    expect(by("type-conflict")[0]!.message).toMatch(/number vs string/);
    expect(by("required-conflict")[0]!.subject).toBe("Walker.email");
    // The required/optional conflict is reported instead of generic variance.
    expect(by("constraint-variance").map((f) => f.subject)).not.toContain("Walker.email");
    expect(by("undefined-entity").map((f) => f.subject)).toEqual(["Payout"]);
    expect(by("multiple-definitions")[0]!.docs).toEqual([ACCEPT, VARIANT]);
    expect(by("unknown-rule-target")[0]!.details).toMatchObject({ target: "Invoice.total" });
    expect(by("unattached-rule").map((f) => f.subject)).toEqual(["Invoices are sent monthly"]);
    expect(by("undeclared-attribute").map((f) => f.subject)).toEqual(["Walker.rating"]);
  });

  it("reports orphans and unextracted docs, and filters by kind and level", async () => {
    await agentIndex(root, { skip: [ACCEPT], extractions: { "02.01-job-variant.md": { docType: "flow", entities: [], relationships: [], rules: [] } } });
    const p = await project();
    const all = await checkProject(p);
    expect(all.findings.filter((f) => f.kind === "not-extracted").map((f) => f.subject)).toEqual([ACCEPT]);
    expect(all.findings.filter((f) => f.kind === "orphan-doc").map((f) => f.subject)).toEqual(expect.arrayContaining([VARIANT]));

    const errorsOnly = await checkProject(p, { minLevel: "error" });
    expect(errorsOnly.findings.every((f) => f.level === "error")).toBe(true);
    const one = await checkProject(p, { kinds: ["orphan-doc"], limit: 1 });
    expect(one.findings).toHaveLength(1);
    expect(one.truncated).toBe(one.byKind["orphan-doc"]! - 1);
  });

  it("normalizes type synonyms", () => {
    expect(normalizeType("Integer")).toBe("number");
    expect(normalizeType("TEXT")).toBe("string");
    expect(normalizeType("unknown")).toBeNull();
    expect(normalizeType("uuid")).toBe("uuid");
  });
});

describe("prd_export", () => {
  it("writes a data dictionary with fields, types, constraints, sources and rules", async () => {
    await agentIndex(root);
    const md = dataDictionary(await project());
    expect(md.startsWith("<!-- docnexus:generated -->")).toBe(true);
    expect(md).toContain("## Walker");
    expect(md).toContain("Also called: Walkers");
    expect(md).toMatch(/\| timeslot \| string \| 30-minute blocks \| .*01-walker-profile\.md/);
    expect(md).toContain("Timeslots must not overlap");
    expect(md).toContain("Related: Job (Walker accepts Job)");
  });

  it("renders a Mermaid ER diagram with sanitized names", async () => {
    const profile = baseExtraction("01-walker-profile.md");
    (profile.entities as { attributes: unknown[] }[])[0]!.attributes.push({ name: "home address", type: "array<string>", constraints: ['must be "valid"'] });
    await agentIndex(root, { extractions: { "01-walker-profile.md": profile } });
    const erd = mermaidErd(await project());
    expect(erd.startsWith("erDiagram\n")).toBe(true);
    expect(erd).toContain("    Walker {");
    expect(erd).toContain('        string email "required, unique"');
    expect(erd).toContain("        array_string home_address \"must be 'valid'\"");
    expect(erd).toContain('    Walker }o--o{ Job : "Walker accepts Job"');
  });

  it("aliases entity names that are not valid Mermaid ids", async () => {
    const profile = baseExtraction("01-walker-profile.md");
    profile.entities = [{ name: "User Profile", role: "defines", attributes: [] }, { name: "2FA Token", role: "defines", attributes: [] }];
    profile.relationships = [{ from: "User Profile", to: "2FA Token", type: "RELATES_TO", description: 'has "tokens"' }];
    await agentIndex(root, { extractions: { "01-walker-profile.md": profile } });
    const erd = mermaidErd(await project());
    expect(erd).toContain('    User_Profile["User Profile"] {');
    expect(erd).toContain('    _2FA_Token["2FA Token"] {');
    expect(erd).toContain("    User_Profile }o--o{ _2FA_Token : \"has 'tokens'\"");
  });

  it("scopes to entities plus neighbors, and never indexes its own output", async () => {
    await agentIndex(root);
    const p = await project();
    expect(mermaidErd(p, { entities: ["Job"] })).not.toContain("Walker {");
    expect(mermaidErd(p, { entities: ["Job"], depth: 1 })).toContain("Walker {");
    expect(dataDictionary(p, { entities: ["Nope"] })).toContain("Not found in the graph: Nope");

    const out = path.join(root, "docs-out");
    const written = await writeExports(p, out, ["dictionary", "erd"]);
    expect(written.map((f) => path.basename(f)).sort()).toEqual(["data-dictionary.md", "erd.md", "erd.mmd"]);
    // Exports written inside the PRD folder are skipped by the loader.
    expect((await loadFolder(root)).docs.map((d) => d.path).filter((d) => d.startsWith("docs-out"))).toEqual([]);
    await writeExports(p, files.exports(root), ["erd"]);
  });
});

describe("prd_trace", () => {
  it("prefers domain edges, walks attributes, and reports no-path and unknown names", async () => {
    await agentIndex(root);
    const p = await project();
    const direct = tracePath(p, "Walker", "Job");
    expect(direct).toMatchObject({ found: true, hops: 1 });
    expect(direct.path[0]).toMatchObject({ edge: "RELATES_TO", direction: "out" });

    const viaRule = tracePath(p, "Walker.timeslot", "Timeslots must not overlap");
    expect(viaRule.path.map((s) => s.edge)).toEqual(["CONSTRAINED_BY"]);

    const toDoc = tracePath(p, "Job", VARIANT);
    expect(toDoc.docs).toEqual([VARIANT]);

    expect(tracePath(p, "Walker", "Nothing here zz").found).toBe(false);
    expect(tracePath(p, "Walker", "Nothing here zz").message).toMatch(/Nothing in the graph matches/);
    expect(tracePath(p, "Walker", "Walkers").message).toMatch(/same node/);
  });
});

describe("prd_detect_changes", () => {
  it("reports nothing right after a build", async () => {
    await agentIndex(root);
    const r = await detectChanges(await project());
    expect(r.docs).toEqual([]);
    expect(r.summary).toMatch(/No PRDs changed/);
  });

  it("lists changed docs as pending until they are re-extracted", async () => {
    await agentIndex(root);
    await fs.appendFile(path.join(root, PROFILE), "\nEdited.\n");
    const r = await detectChanges(await project());
    expect(r.pending).toEqual([PROFILE]);
    expect(r.docs).toEqual([{ path: PROFILE, status: "modified", changes: [] }]);
    expect(r.next).toMatch(/Extract the pending docs/);
  });

  it("diffs fields, constraints, rules and relationships, and finds the PRDs they hit", async () => {
    await agentIndex(root);
    // The profile changes timeslot blocks, drops email, and adds a required phone field.
    const profile = baseExtraction("01-walker-profile.md");
    (profile.entities as { attributes: unknown[] }[])[0]!.attributes = [
      { name: "kyc_status", type: "enum" },
      { name: "timeslot", type: "string", constraints: ["60-minute blocks"] },
      { name: "phone", type: "string", constraints: ["required"] },
    ];
    await editAndResubmit(PROFILE, profile);
    // Accept-job rewords its rule and drops the relationship.
    const accept = baseExtraction("01-accept-job.md");
    accept.rules = [{ description: "Timeslots must never overlap", applies_to: ["Walker.timeslot"] }];
    accept.relationships = [];
    await editAndResubmit(ACCEPT, accept);

    const r = await detectChanges(await project());
    expect(r.pending).toEqual([]);
    const profileChanges = r.docs.find((d) => d.path === PROFILE)!.changes;
    expect(profileChanges).toEqual(
      expect.arrayContaining([
        { kind: "attribute", change: "removed", subject: "Walkers.email" },
        { kind: "attribute", change: "changed", subject: "Walkers.timeslot", field: "constraints", before: ["30-minute blocks"], after: ["60-minute blocks"] },
        { kind: "attribute", change: "added", subject: "Walkers.phone" },
      ]),
    );
    const acceptChanges = r.docs.find((d) => d.path === ACCEPT)!.changes;
    expect(acceptChanges).toEqual(
      expect.arrayContaining([
        { kind: "rule", change: "changed", subject: "Timeslots must not overlap", field: "text", before: "Timeslots must not overlap", after: "Timeslots must never overlap" },
        { kind: "relationship", change: "removed", subject: "Walker → Job (Walker accepts Job)" },
      ]),
    );

    // Sign-in still uses Walker.email, which the profile removed: HIGH.
    const signIn = r.affected.find((a) => a.doc.path === SIGN_IN)!;
    expect(signIn.severity).toBe("HIGH");
    expect(signIn.rationale).toMatch(/removed/);
    expect(signIn.via.some((v) => v.includes("Walkers.email removed"))).toBe(true);
    // Accept-job is affected by the timeslot change and is itself changed.
    const acceptHit = r.affected.find((a) => a.doc.path === ACCEPT)!;
    expect(acceptHit.alsoChanged).toBe(true);
    expect(r.severity).toBe("HIGH");
    expect(r.next).toMatch(/prd_build_graph/);

    // Building makes this the new baseline.
    await buildProject(root);
    expect((await detectChanges(await project())).docs).toEqual([]);
  });

  it("flags a new required field to PRDs using the entity as MEDIUM, optional as LOW", async () => {
    await agentIndex(root);
    const profile = baseExtraction("01-walker-profile.md");
    (profile.entities as { attributes: unknown[] }[])[0]!.attributes.push({ name: "phone", type: "string", constraints: ["required"] });
    await editAndResubmit(PROFILE, profile);
    let r = await detectChanges(await project());
    expect(r.affected.find((a) => a.doc.path === SIGN_IN)).toMatchObject({ severity: "MEDIUM" });

    (profile.entities as { attributes: { constraints?: string[] }[] }[])[0]!.attributes.at(-1)!.constraints = [];
    await editAndResubmit(PROFILE, profile);
    r = await detectChanges(await project());
    expect(r.affected.find((a) => a.doc.path === SIGN_IN)).toMatchObject({ severity: "LOW" });
  });

  it("detects added, removed and moved docs", async () => {
    await agentIndex(root);
    await fs.rename(path.join(root, VARIANT), path.join(root, `${SPEC}/02-mobile-app/02-jobs/02.02-job-variant.md`));
    await fs.rm(path.join(root, SIGN_IN));
    await fs.writeFile(path.join(root, `${SPEC}/new-payouts.md`), "# Payouts\nWalkers get paid weekly.\n");
    await reindexFolder(root);
    const r = await detectChanges(await project());
    const status = Object.fromEntries(r.docs.map((d) => [d.path, d.status]));
    expect(status[`${SPEC}/02-mobile-app/02-jobs/02.02-job-variant.md`]).toBe("moved");
    expect(status[SIGN_IN]).toBe("removed");
    expect(status[`${SPEC}/new-payouts.md`]).toBe("added");
    expect(r.pending).toEqual([`${SPEC}/new-payouts.md`]);
    // Removing sign-in removes the KYC rule it defined.
    expect(r.docs.find((d) => d.path === SIGN_IN)!.changes).toEqual(
      expect.arrayContaining([{ kind: "rule", change: "removed", subject: "Walker must complete KYC before accepting jobs" }]),
    );
  });
});
