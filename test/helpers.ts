import { cpSync, mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildProject, nextDocs, reindexFolder, submitExtractions, type BuildInput, type BuildResult } from "../src/indexer.js";

export const FIXTURE = path.resolve(import.meta.dirname, "fixtures/prds");

/** Copy the fixture into a temp dir so tests can write .docnexus/ freely. */
export function tempCopy(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "docnexus-"));
  cpSync(FIXTURE, dir, { recursive: true });
  return dir;
}

export function tempHome(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "docnexus-home-"));
  process.env.DOCNEXUS_HOME = dir;
  return dir;
}

const EXTRACTIONS: Record<string, unknown> = {
  "01-sign-in.md": {
    docType: "flow",
    entities: [
      { name: "Walker", role: "references", attributes: [{ name: "email", type: "string", constraints: ["required", "unique"] }] },
    ],
    relationships: [],
    rules: [{ description: "Walker must complete KYC before accepting jobs", applies_to: ["Walker.kyc_status"] }],
  },
  "01-walker-profile.md": {
    docType: "definition",
    entities: [
      {
        name: "Walkers",
        role: "defines",
        attributes: [
          { name: "email", type: "string", constraints: ["required"] },
          { name: "kyc_status", type: "enum" },
          { name: "timeslot", type: "string", constraints: ["30-minute blocks"] },
        ],
      },
    ],
    relationships: [],
    rules: [],
  },
  "01-accept-job.md": {
    docType: "flow",
    entities: [
      { name: "Walker", role: "references", attributes: [{ name: "timeslot" }] },
      { name: "Job", role: "defines", attributes: [{ name: "status", type: "enum" }] },
    ],
    relationships: [{ from: "Walker", to: "Job", type: "RELATES_TO", description: "Walker accepts Job" }],
    rules: [{ description: "Timeslots must not overlap", applies_to: ["Walker.timeslot"] }],
  },
  "02.01-job-variant.md": {
    docType: "flow",
    entities: [{ name: "Job", role: "references", attributes: [] }],
    relationships: [],
    rules: [],
  },
};

export function extractionFor(docPath: string): unknown {
  for (const [file, value] of Object.entries(EXTRACTIONS)) if (docPath.endsWith(file)) return value;
  return { docType: "specification", entities: [], relationships: [], rules: [] };
}

/** Plays the calling agent: scan, extract every pending doc from canned data, then build. */
export async function agentIndex(
  root: string,
  opts: { skip?: string[]; build?: BuildInput } = {},
): Promise<BuildResult> {
  await reindexFolder(root);
  const skip = opts.skip ?? [];
  for (;;) {
    const batch = await nextDocs(root, { limit: 10, skip });
    if (batch.docs.length === 0) break;
    await submitExtractions(
      root,
      batch.docs.map((d) => ({ path: d.path, sha1: d.sha1, extraction: extractionFor(d.path) })),
    );
  }
  return buildProject(root, opts.build);
}
