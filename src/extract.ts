import { promises as fs } from "node:fs";
import path from "node:path";
import { ExtractionSchema, type Extraction, type LoadedDoc, type ParsedDoc } from "./types.js";

/**
 * The calling agent does the extraction. These instructions are returned by `prd_next_docs`
 * so any MCP client knows exactly what to read for and what JSON to submit.
 */
export const EXTRACTION_INSTRUCTIONS = `You are extracting the structured domain model from Product Requirements Documents (PRDs). For each document below, produce one JSON object and submit all of them with prd_submit_extractions.

For each entity mentioned:
- Set "role" to "defines" if this doc is the source of truth for its structure, or "references" if it only uses the entity and defines it elsewhere.
- List its attributes with types and constraints.

For relationships:
- Only extract relationships explicitly stated or strongly implied by the doc.
- Set "type" to "RELATES_TO" and put a verb phrase in "description", e.g. "Walker completes Job".

For business rules:
- Extract constraints, preconditions, validation rules, and behavioral requirements.
- In "applies_to", list the entities or attributes each rule applies to, as "Entity" or "Entity.attribute".

Classify the doc as "definition" (mainly defines entities and their fields), "flow" (mainly describes a user flow), or "specification".

Use singular, capitalized entity names (Walker, not walkers) and the same name for the same concept in every doc. Do not invent entities or relationships the document does not support.

JSON shape:
{
  "docType": "specification" | "definition" | "flow",
  "entities": [
    { "name": "Walker", "role": "defines" | "references",
      "attributes": [ { "name": "timeslot", "type": "string", "constraints": ["required"] } ] }
  ],
  "relationships": [ { "from": "Walker", "to": "Job", "type": "RELATES_TO", "description": "Walker completes Job" } ],
  "rules": [ { "description": "Walker must complete KYC before accepting jobs", "applies_to": ["Walker.kyc_status", "Job"] } ]
}`;

const MAX_DOC_CHARS = 60_000;

export interface DocForExtraction {
  path: string;
  sha1: string;
  title: string;
  /** Tables found in the doc, as plain text (hints for attributes and fields). */
  tables: string[];
  content: string;
  truncated: boolean;
}

export function docForExtraction(doc: LoadedDoc, parsed: ParsedDoc): DocForExtraction {
  const truncated = doc.content.length > MAX_DOC_CHARS;
  return {
    path: doc.path,
    sha1: doc.sha1,
    title: parsed.title,
    tables: parsed.tableHints.slice(0, 20),
    content: truncated ? doc.content.slice(0, MAX_DOC_CHARS) : doc.content,
    truncated,
  };
}

// ---- Extraction cache, keyed by content SHA-1 -------------------------------

export async function readCached(cacheDir: string, sha: string): Promise<Extraction | null> {
  try {
    const raw = JSON.parse(await fs.readFile(path.join(cacheDir, `${sha}.json`), "utf8"));
    const parsed = ExtractionSchema.safeParse(raw);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export async function writeCached(cacheDir: string, sha: string, extraction: Extraction): Promise<void> {
  await fs.mkdir(cacheDir, { recursive: true });
  const file = path.join(cacheDir, `${sha}.json`);
  await fs.writeFile(`${file}.tmp`, JSON.stringify(extraction, null, 2), "utf8");
  await fs.rename(`${file}.tmp`, file);
}

export async function clearCache(cacheDir: string): Promise<void> {
  await fs.rm(cacheDir, { recursive: true, force: true });
}
