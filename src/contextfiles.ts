import { promises as fs } from "node:fs";
import path from "node:path";
import { PACKAGE } from "./pkg.js";

export const START = "<!-- docnexus:start -->";
export const END = "<!-- docnexus:end -->";

/**
 * The managed block `docnexus init` writes into AGENTS.md and CLAUDE.md. Written as triggers
 * ("when X happens, do Y") so agents keep the graph current without the user running anything.
 * No absolute paths: the file is usually committed and read on other machines.
 */
export function contextBlock(projectName: string): string {
  return `${START}
## DocNexus: PRD knowledge graph

The PRDs in this folder are indexed by DocNexus as project \`${projectName}\`. Use the \`docnexus\` MCP tools on your own, without waiting to be asked, and pass \`project: "${projectName}"\` to every tool (this folder's absolute path also works). If the tools aren't available, tell the user to add the MCP server: \`npx -y ${PACKAGE.name}\`.

### When to use it

- **When you start working in this folder:** call \`prd_index_status\`.
  - Unknown project (for example a fresh clone): call \`prd_reindex\` with \`path\` set to this folder, then index it.
  - \`built: false\`: index it. Loop \`prd_next_docs\` -> read each doc -> \`prd_submit_extractions\` until nothing is pending, then \`prd_entity_candidates\`, decide merges, and \`prd_build_graph\`.
  - \`stale: true\`: refresh it (below).
- **Before you edit or add a PRD:** run \`prd_impact\` on each entity or field you will change, or \`prd_analyze\` on the draft. Tell the user about HIGH connections before writing.
- **After any PRD here is added, edited, moved, or deleted** (by you or by the user), refresh the index:
  1. \`prd_reindex\`, then \`prd_next_docs\` and \`prd_submit_extractions\` until nothing is pending. Only changed docs come back.
  2. \`prd_detect_changes\`: summarize what changed and which other PRDs it affects, HIGH first. Fix or flag the affected PRDs.
  3. \`prd_entity_candidates\` if new entities appeared, then \`prd_build_graph\`. This makes the current state the baseline for the next change.
- **Questions about the requirements:** use \`prd_query\`, \`prd_context\`, and \`prd_trace\` before grepping the docs.
- **Before a review or release, or when asked about consistency:** run \`prd_check\`.
- **When asked for a data dictionary or ERD:** \`prd_export\` with \`format: "dictionary"\` or \`"erd"\`.

Severities are a rule-based baseline; refine them from each connection's path, rules, and snippet. The user makes the final call.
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
