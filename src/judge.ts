import { promises as fs } from "node:fs";
import path from "node:path";
import type { Project } from "./engine.js";

/**
 * Severity is judged by the calling agent, not the server. The server supplies a rule-based
 * baseline plus the evidence an agent needs to refine it: the path, the rules on it, and the
 * part of each connected doc that mentions the touched node.
 */
export const SEVERITY_GUIDE = `severity is a rule-based baseline. Refine it using each connection's path, rules, and snippet:
- LOW: no conflict expected, or the change is purely additive.
- MEDIUM: related, but the change is compatible with the other doc's current behavior.
- HIGH: the change touches constraints, definitions, or validation rules in the other doc that may need updating.
CONSTRAINED_BY and DEFINES edges weigh toward HIGH. Your judgment is advisory.`;

/** Pull the part of a doc most relevant to the touched node: lines that mention it, else the top. */
export function relevantSnippet(content: string, terms: string[], maxChars = 600): string {
  const lowered = terms.map((t) => t.toLowerCase()).filter((t) => t.length > 1);
  const lines = content.split("\n");
  const hits: string[] = [];
  lines.forEach((line, i) => {
    if (lowered.some((t) => line.toLowerCase().includes(t))) {
      const slice = lines.slice(Math.max(0, i - 1), i + 2).join("\n");
      if (!hits.includes(slice)) hits.push(slice);
    }
  });
  const text = hits.length ? hits.join("\n...\n") : content;
  return text.length > maxChars ? text.slice(0, maxChars) + "\n[truncated]" : text;
}

export type WithSnippet<T> = T & { snippet?: string };

/** Attach a relevant snippet to each connection (best effort: a doc removed since indexing gets none). */
export async function attachSnippets<T extends { doc: { path: string } }>(
  project: Project,
  connections: T[],
  subjects: string[],
  limit = 15,
): Promise<WithSnippet<T>[]> {
  const terms = subjects.flatMap((s) => [s, ...s.split(/[.\s]+/)]);
  const out: WithSnippet<T>[] = [];
  for (const [i, c] of connections.entries()) {
    if (i >= limit) {
      out.push(c);
      continue;
    }
    try {
      const text = await fs.readFile(path.join(project.entry.path, c.doc.path), "utf8");
      out.push({ ...c, snippet: relevantSnippet(text, terms) });
    } catch {
      out.push(c);
    }
  }
  return out;
}
