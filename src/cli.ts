#!/usr/bin/env node
import { Command, InvalidArgumentError } from "commander";
import path from "node:path";
import { initProject } from "./indexer.js";
import { runUi } from "./ui/server.js";
import { runMcpStdio } from "./mcp.js";
import { loadFolder, renderTree } from "./loader.js";
import { EDITORS, hookResponse, setup, uninstall, type EditorId } from "./setup.js";

const program = new Command();
program.name("docnexus").description("MCP server: entity-relationship knowledge graph over a folder of markdown PRDs");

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
    if (r.contextFiles.length) console.log(`Updated ${r.contextFiles.join(", ")}`);
    if (r.pending) console.log(`\nNext, ask your agent (it needs the docnexus MCP server enabled):\n  "${r.prompt}"`);
    else console.log(`\n${r.next}`);
  });

program
  .command("tree")
  .description("List the markdown files that would be indexed (honors .gitignore and .docnexusignore)")
  .argument("<path>", "folder of PRDs")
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
