#!/usr/bin/env node
import { Command, InvalidArgumentError } from "commander";
import { promises as fs } from "node:fs";
import path from "node:path";
import { CHECK_DESCRIPTIONS, checkProject, type CheckLevel } from "./check.js";
import { loadProject, resolveEntry } from "./engine.js";
import { writeExports, type ExportFormat } from "./export.js";
import { initProject } from "./indexer.js";
import { files } from "./store.js";
import { runUi } from "./ui/server.js";
import { runMcpStdio } from "./mcp.js";
import { loadFolder, renderTree } from "./loader.js";
import { EDITORS, hookResponse, setup, uninstall, type EditorId } from "./setup.js";
import { PACKAGE } from "./pkg.js";
import { runUpdate } from "./update.js";
import { renderVersionReport, versionReport } from "./version.js";

const program = new Command();
program
  .name("docnexus")
  .description("MCP server: entity-relationship knowledge graph over a folder of markdown PRDs")
  .version(PACKAGE.version, "-V, --version", "print the installed version and exit");

program
  .command("version")
  .description("Show the installed version and whether a newer one is on npm")
  .option("--offline", "skip the npm check")
  .option("--json", "print as JSON")
  .action(async (o: { offline?: boolean; json?: boolean }) => {
    const report = await versionReport({ offline: o.offline });
    console.log(o.json ? JSON.stringify(report, null, 2) : renderVersionReport(report));
  });

program
  .command("init")
  .description("Register a PRD folder (default: current directory) so agents can index it. Makes no LLM calls.")
  .argument("[path]", "folder of PRDs", ".")
  .option("--skip-context-files", "don't write the managed DocNexus block into AGENTS.md / CLAUDE.md")
  .action(async (folder: string, o: { skipContextFiles?: boolean }) => {
    const root = path.resolve(folder);
    let r;
    try {
      r = await initProject(root, { contextFiles: !o.skipContextFiles });
    } catch (err) {
      if (/No markdown files/.test((err as Error).message)) {
        throw new Error(`${(err as Error).message}\nWrite your first PRD (a doc defining your core entities is a good start), then run init again.`);
      }
      throw err;
    }
    console.log(`Registered "${r.registry.name}" at ${r.registry.path}`);
    console.log(`${r.docs} docs (${r.ignored} ignored), ${r.pending} need extraction${r.built ? " (already built before)" : ""}`);
    if (r.contextFiles.length) {
      console.log(`Updated ${r.contextFiles.join(", ")}: agents working here will keep the index current on their own.`);
      const repo = await gitRoot(root);
      if (repo && repo !== root) {
        console.log(
          `Note: this folder is inside the repo at ${repo}. Claude Code reads ${path.relative(repo, root)}/CLAUDE.md when it works in this folder, ` +
            `but some agents only read AGENTS.md at the repo root. If yours does, copy the DocNexus block there.`,
        );
      }
    }
    if (r.pending) console.log(`\nNext, ask your agent (it needs the docnexus MCP server enabled):\n  "${r.prompt}"`);
    else console.log(`\n${r.next}`);
  });

/** Nearest ancestor (or the folder itself) containing `.git`, or null. */
async function gitRoot(dir: string): Promise<string | null> {
  for (let d = dir; ; d = path.dirname(d)) {
    if (await fs.stat(path.join(d, ".git")).then(() => true, () => false)) return d;
    if (path.dirname(d) === d) return null;
  }
}

/** Load a built project by folder path (CLI commands take paths, not registry names). */
async function builtProject(folder: string) {
  return loadProject(await resolveEntry(path.resolve(folder)));
}

program
  .command("check")
  .description("Consistency checks on a built PRD graph (no LLM). Exits 1 if any error-level finding.")
  .argument("[path]", "folder of PRDs", ".")
  .option("--level <level>", "minimum level to show: error, warning, info", "info")
  .option("--json", "print the full report as JSON")
  .action(async (folder: string, o: { level: string; json?: boolean }) => {
    if (!["error", "warning", "info"].includes(o.level)) throw new InvalidArgumentError("--level must be error, warning, or info");
    const project = await builtProject(folder);
    const report = await checkProject(project, { minLevel: o.level as CheckLevel, limit: 10_000 });
    if (o.json) console.log(JSON.stringify(report, null, 2));
    else {
      const { errors, warnings, info } = report.summary;
      console.log(`${errors} error(s), ${warnings} warning(s), ${info} info`);
      let kind = "";
      for (const f of report.findings) {
        if (f.kind !== kind) {
          kind = f.kind;
          console.log(`\n${f.level.toUpperCase()} ${f.kind}: ${CHECK_DESCRIPTIONS[f.kind]}`);
        }
        console.log(`  - ${f.message}`);
      }
    }
    if (report.summary.errors > 0) process.exitCode = 1;
  });

program
  .command("export")
  .description("Write a data dictionary and a Mermaid ER diagram from a built PRD graph")
  .argument("[path]", "folder of PRDs", ".")
  .option("--out <dir>", "output folder (default: <path>/.docnexus/exports)")
  .option("--format <list>", "comma-separated: dictionary, erd", "dictionary,erd")
  .option("--entities <list>", "comma-separated entity names to include (default: all)")
  .option("--depth <n>", "with --entities, include entities this many relationship hops away", "0")
  .action(async (folder: string, o: { out?: string; format: string; entities?: string; depth: string }) => {
    const formats = o.format.split(",").map((f) => f.trim()).filter(Boolean);
    const bad = formats.filter((f) => f !== "dictionary" && f !== "erd");
    if (bad.length || formats.length === 0) throw new InvalidArgumentError(`--format must list dictionary and/or erd (got: ${o.format})`);
    const depth = Number(o.depth);
    if (!Number.isInteger(depth) || depth < 0) throw new InvalidArgumentError("--depth must be a non-negative integer");
    const project = await builtProject(folder);
    const out = path.resolve(o.out ?? files.exports(project.entry.path));
    const written = await writeExports(project, out, formats as ExportFormat[], {
      entities: o.entities?.split(",").map((e) => e.trim()).filter(Boolean),
      depth,
    });
    for (const f of written) console.log(`wrote ${f}`);
  });

program
  .command("update")
  .description("Update docnexus to the latest release (runs npm install -g for a global install; otherwise explains how)")
  .option("-y, --yes", "run the update without asking")
  .option("--dry-run", "show what would run, change nothing")
  .action(async (o: { yes?: boolean; dryRun?: boolean }) => {
    process.exitCode = await runUpdate({ yes: o.yes, dryRun: o.dryRun });
  });

program
  .command("tree")
  .description("List the markdown files that would be indexed (honors .gitignore and .docnexusignore)")
  .argument("[path]", "folder of PRDs", ".")
  .action(async (folder: string) => {
    const { docs, ignoredCount } = await loadFolder(folder);
    console.log(renderTree(docs.map((d) => d.path)));
    console.log(`\n${docs.length} docs (${ignoredCount} ignored)`);
  });

program
  .command("mcp", { isDefault: true })
  .description("Run the MCP server over stdio (default command; serves every project in ~/.docnexus/registry.json)")
  .action(async () => {
    await runMcpStdio();
  });

program
  .command("ui")
  .description("Open the optional browser UI (graph view and PRD analysis) on localhost")
  .option("--port <n>", "port to listen on", "4747")
  .action(async (o: { port: string }) => {
    const port = Number(o.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`Invalid port: ${o.port}`);
    await runUi(port);
    console.log(`DocNexus UI: http://127.0.0.1:${port}  (Ctrl+C to stop)`);
  });

const editorIds = EDITORS.map((e) => e.id).join(", ");

function parseEditors(v: string): EditorId[] {
  const ids = v.split(",").map((x) => x.trim()).filter(Boolean) as EditorId[];
  const bad = ids.filter((i) => !EDITORS.some((e) => e.id === i));
  if (bad.length) throw new InvalidArgumentError(`unknown editor(s): ${bad.join(", ")}. Choose from: ${editorIds}`);
  return ids;
}

function printActions(actions: { editor: string; file: string; change: string; detail?: string }[]): void {
  if (actions.length === 0) console.log("Nothing to do.");
  for (const a of actions) console.log(`${a.change.padEnd(9)} ${a.editor}: ${a.file}${a.detail ? ` (${a.detail})` : ""}`);
}

program
  .command("setup")
  .description("Register the MCP server with detected editors (idempotent; backs up each config once)")
  .option("-c, --editors <list>", `comma-separated subset of: ${editorIds}`, parseEditors)
  .option("--hook", "also install the Claude Code hook that reminds the agent to run prd_impact before editing a PRD")
  .option("--dry-run", "show what would change without writing")
  .action(async (o: { editors?: EditorId[]; hook?: boolean; dryRun?: boolean }) => {
    printActions(await setup({ editors: o.editors, hook: o.hook, dryRun: o.dryRun }));
    if (o.dryRun) console.log("\nDry run: nothing was written.");
  });

program
  .command("uninstall")
  .description("Remove what `setup` added. Dry run unless --force.")
  .option("-c, --editors <list>", `comma-separated subset of: ${editorIds}`, parseEditors)
  .option("--force", "apply the removal")
  .action(async (o: { editors?: EditorId[]; force?: boolean }) => {
    printActions(await uninstall({ editors: o.editors, force: o.force }));
    if (!o.force) console.log("\nDry run: pass --force to apply.");
  });

program
  .command("hook", { hidden: true })
  .description("Claude Code PreToolUse hook entry point (reads the hook JSON on stdin)")
  .action(async () => {
    const chunks: Buffer[] = [];
    for await (const c of process.stdin) chunks.push(c as Buffer);
    const out = await hookResponse(Buffer.concat(chunks).toString("utf8"));
    if (out) process.stdout.write(out + "\n");
  });

program.parseAsync().catch((err: Error) => {
  console.error(`Error: ${err.message}`);
  process.exit(1);
});
