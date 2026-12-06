import { z } from "zod";

export const SCHEMA_VERSION = 1;

export type Platform = "web-app" | "mobile-app" | "shared";
export type DocType = "specification" | "definition" | "flow";

export type EdgeType =
  | "HAS_ATTRIBUTE"
  | "RELATES_TO"
  | "CONSTRAINED_BY"
  | "DEFINES"
  | "REFERENCES"
  | "LINKS_TO";

export type NodeType = "entity" | "attribute" | "rule" | "document";

/** A markdown file discovered in the indexed folder. */
export interface LoadedDoc {
  /** Path relative to the indexed folder root, forward slashes. */
  path: string;
  content: string;
  sha1: string;
}

export interface ParsedSection {
  heading: string;
  depth: number;
}

export interface ParsedDoc {
  path: string;
  title: string;
  sections: ParsedSection[];
  /** Resolved doc paths this doc links to (only links that match an indexed doc). */
  links: string[];
  /** Link targets that look internal but match no indexed doc. */
  brokenLinks: string[];
  images: string[];
  /** Tables rendered as plain text, passed to the LLM as hints. */
  tableHints: string[];
}

export interface DocMetadata {
  platform: Platform;
  featureArea: string | null;
  /** Numeric prefix stem used to group variants of one flow, e.g. "02" for 02.01-x.md. */
  flowGroup: string | null;
  displayTitle: string;
}

// ---- LLM extraction schema ------------------------------------------------

export const ExtractionSchema = z.object({
  docType: z.enum(["specification", "definition", "flow"]),
  entities: z
    .array(
      z.object({
        name: z.string().min(1),
        role: z.enum(["defines", "references"]),
        attributes: z
          .array(
            z.object({
              name: z.string().min(1),
              type: z.string().optional().default("unknown"),
              constraints: z.array(z.string()).optional().default([]),
            }),
          )
          .optional()
          .default([]),
      }),
    )
    .default([]),
  relationships: z
    .array(
      z.object({
        from: z.string().min(1),
        to: z.string().min(1),
        type: z.string().optional().default("RELATES_TO"),
        description: z.string().optional().default(""),
      }),
    )
    .default([]),
  rules: z
    .array(
      z.object({
        description: z.string().min(1),
        applies_to: z.array(z.string()).optional().default([]),
      }),
    )
    .default([]),
});

export type Extraction = z.infer<typeof ExtractionSchema>;

export interface ExtractionError {
  path: string;
  error: string;
}

// ---- Entity resolution ----------------------------------------------------

/** A proposed merge: every name in `aliases` collapses into `canonical`. */
export interface MergeProposal {
  canonical: string;
  aliases: string[];
  /** "normalization" merges are deterministic; "agent" merges were decided by the calling agent. */
  source: "normalization" | "agent";
  approved: boolean;
  reason?: string;
}

/** Entity decisions made by the calling agent, persisted so rebuilds are stable. */
export interface Decisions {
  schemaVersion: number;
  /** Agent-chosen merges (normalization merges are always applied and not stored here). */
  merges: MergeProposal[];
  /** Canonical entity keys the agent removed as hallucinated or out of scope. */
  deletedEntities: string[];
  /** `${docPath}::${entityKey}` -> forced role for that doc. */
  roleOverrides: Record<string, "defines" | "references">;
}

// ---- Graph file -----------------------------------------------------------

export interface GraphNode {
  id: string;
  type: NodeType;
  name: string;
  /** Entity: other names seen for it. */
  aliases?: string[];
  /** Attribute: owning entity node id, data type, constraints. */
  entity?: string;
  dataType?: string;
  constraints?: string[];
  /** Document metadata. */
  path?: string;
  title?: string;
  platform?: Platform;
  featureArea?: string | null;
  flowGroup?: string | null;
  docType?: DocType;
  images?: string[];
  /** Rule: full text. */
  description?: string;
}

export interface GraphEdge {
  source: string;
  target: string;
  type: EdgeType;
  description?: string;
}

export interface GraphFile {
  schemaVersion: number;
  nodes: GraphNode[];
  edges: GraphEdge[];
}

export interface MetaFile {
  schemaVersion: number;
  folderHash: string;
  /** doc path -> content SHA-1 at index time, used to count changed/added/removed docs. */
  docHashes: Record<string, string>;
  indexedAt: string;
  counts: { docs: number; entities: number; attributes: number; rules: number; edges: number };
  extractionErrors: ExtractionError[];
}

export const EDGE_TYPES: EdgeType[] = [
  "HAS_ATTRIBUTE",
  "RELATES_TO",
  "CONSTRAINED_BY",
  "DEFINES",
  "REFERENCES",
  "LINKS_TO",
];
