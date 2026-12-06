import { promises as fs } from "node:fs";
import path from "node:path";

export const START = "<!-- docnexus:start -->";
export const END = "<!-- docnexus:end -->";

export function contextBlock(projectName: string): string {
  return `${START}
## DocNexus: PRD knowledge graph

This folder is indexed by DocNexus as project \`${projectName}\`. The graph maps entities, attributes, and business rules across the PRDs, and which docs define or reference each.

**Workflow rule:** before editing or adding a PRD, run \`prd_impact\` on each entity or attribute it touches and review the HIGH-severity connections.

MCP tools (pass \`project: "${projectName}"\` when more than one project is registered):
- \`prd_impact\` \`entity_name\` (e.g. \`Walker.timeslot\`), optional \`change\`: blast radius with LOW/MEDIUM/HIGH severity per connected doc.
- \`prd_query\` \`query\`: find entities, rules, and docs by natural language.
- \`prd_context\` \`name\`: everything known about one entity, attribute, rule, or doc.
- \`prd_index_status\`: counts, last indexed time, and whether PRDs changed since indexing.
- \`prd_reindex\`: refresh the graph after PRDs change (only changed docs are re-extracted).

Start with the resource \`docnexus://project/${projectName}/context\` for an overview. If a tool response says \`stale: true\`, run \`prd_reindex\` first.
${END}`;
}

/** Insert or replace the managed block, leaving everything else in the file untouched. */
export function applyBlock(existing: string | null, block: string): string {
  if (existing === null || existing.trim() === "") return block + "\n";
  const start = existing.indexOf(START);
  const end = existing.indexOf(END);
  if (start !== -1 && end > start) {
    return existing.slice(0, start) + block + existing.slice(end + END.length);
  }
  return existing.replace(/\s*$/, "") + "\n\n" + block + "\n";
}

export async function writeContextFiles(root: string, projectName: string): Promise<string[]> {
  const written: string[] = [];
  const block = contextBlock(projectName);
  for (const name of ["AGENTS.md", "CLAUDE.md"]) {
    const file = path.join(root, name);
    const existing = await fs.readFile(file, "utf8").catch((e: NodeJS.ErrnoException) => {
      if (e.code === "ENOENT") return null;
      throw e;
    });
    const next = applyBlock(existing, block);
    if (next !== existing) {
      await fs.writeFile(file, next, "utf8");
      written.push(name);
    }
  }
  return written;
}
