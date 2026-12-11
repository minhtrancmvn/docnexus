import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { applyBlock, contextBlock, END, START } from "../src/contextfiles.js";
import { buildProject } from "../src/indexer.js";
import { hookResponse, setup, uninstall } from "../src/setup.js";
import { agentIndex, tempCopy, tempHome } from "./helpers.js";

const cmd = { command: "/usr/bin/node", args: ["/x/cli.js", "mcp"] };
let home: string;

beforeEach(() => {
  tempHome();
  home = mkdtempSync(path.join(os.tmpdir(), "fakehome-"));
});

const read = (p: string) => JSON.parse(readFileSync(p, "utf8"));

describe("context files", () => {
  it("creates, replaces only the managed block, and is stable", () => {
    const first = applyBlock(null, contextBlock("p"));
    expect(first).toContain(START);
    const user = `# Mine\n\nkeep this\n\n${contextBlock("old")}\n\ntrailing\n`;
    const next = applyBlock(user, contextBlock("new"));
    expect(next).toContain("keep this");
    expect(next).toContain("trailing");
    expect(next).toContain('project `new`');
    expect(next).not.toContain('project `old`');
    expect(next.split(START).length).toBe(2);
    expect(applyBlock(next, contextBlock("new"))).toBe(next);
    expect(applyBlock("# Existing", contextBlock("p"))).toMatch(/^# Existing\n\n<!-- docnexus:start -->/);
    expect(END).toBeTruthy();
  });

  it("is written only when requested", async () => {
    const a = tempCopy();
    await agentIndex(a);
    expect(existsSync(path.join(a, "AGENTS.md"))).toBe(false);
    await buildProject(a, { writeContextFiles: true });
    expect(readFileSync(path.join(a, "AGENTS.md"), "utf8")).toContain("prd_impact");
    expect(existsSync(path.join(a, "CLAUDE.md"))).toBe(true);
  });
});

describe("context block content", () => {
  it("tells the agent when to refresh the index on its own", () => {
    const b = contextBlock("my-prds");
    expect(b).toContain('project: "my-prds"');
    expect(b).toMatch(/After any PRD here is added, edited, moved, or deleted/);
    for (const tool of ["prd_index_status", "prd_reindex", "prd_next_docs", "prd_submit_extractions", "prd_detect_changes", "prd_build_graph", "prd_impact", "prd_analyze", "prd_check"]) {
      expect(b).toContain(tool);
    }
    expect(b).toContain("npx -y @kaishj91/docnexus-mcp");
    // Committed to git and read on other machines: no absolute paths.
    expect(b).not.toMatch(/\/Users\/|\/home\/|[A-Z]:\\/);
  });
});

describe("setup / uninstall", () => {
  it("only configures detected editors, backs up, and is idempotent", async () => {
    mkdirSync(path.join(home, ".cursor"), { recursive: true });
    writeFileSync(path.join(home, ".cursor", "mcp.json"), JSON.stringify({ mcpServers: { other: { command: "x" } } }));

    const first = await setup({ home, command: cmd });
    expect(first.find((a) => a.editor === "Cursor")!.change).toBe("added");
    expect(first.find((a) => a.editor === "Claude Code")!.change).toBe("skipped");
    const cfg = read(path.join(home, ".cursor", "mcp.json"));
    expect(cfg.mcpServers.other).toEqual({ command: "x" });
    expect(cfg.mcpServers.docnexus).toEqual({ command: cmd.command, args: cmd.args });
    expect(existsSync(path.join(home, ".cursor", "mcp.json.docnexus-backup"))).toBe(true);

    const second = await setup({ home, command: cmd });
    expect(second.find((a) => a.editor === "Cursor")!.change).toBe("unchanged");
  });

  it("dry run writes nothing; explicit editors are created", async () => {
    const dry = await setup({ home, editors: ["kiro"], dryRun: true, command: cmd });
    expect(dry[0]!.change).toBe("added");
    expect(existsSync(path.join(home, ".kiro", "settings", "mcp.json"))).toBe(false);
    await setup({ home, editors: ["kiro"], command: cmd });
    expect(read(path.join(home, ".kiro", "settings", "mcp.json")).mcpServers.docnexus.command).toBe(cmd.command);
  });

  it("refuses to rewrite a config it cannot parse", async () => {
    mkdirSync(path.join(home, ".cursor"), { recursive: true });
    writeFileSync(path.join(home, ".cursor", "mcp.json"), "{ // comment\n}");
    await expect(setup({ home, editors: ["cursor"], command: cmd })).rejects.toThrow(/not plain JSON/);
  });

  it("uninstall is a dry run unless forced and leaves other servers alone", async () => {
    mkdirSync(path.join(home, ".cursor"), { recursive: true });
    writeFileSync(path.join(home, ".cursor", "mcp.json"), JSON.stringify({ mcpServers: { other: { command: "x" } } }));
    await setup({ home, command: cmd, hook: true, editors: ["cursor", "claude"] });

    const dry = await uninstall({ home });
    expect(dry.map((a) => a.editor).sort()).toEqual(["Claude Code", "Claude Code hook", "Cursor"]);
    expect(read(path.join(home, ".cursor", "mcp.json")).mcpServers.docnexus).toBeDefined();

    await uninstall({ home, force: true });
    expect(read(path.join(home, ".cursor", "mcp.json")).mcpServers).toEqual({ other: { command: "x" } });
    expect(read(path.join(home, ".claude", "settings.json")).hooks).toEqual({});
  });

  it("installs the hook once", async () => {
    await setup({ home, editors: [], hook: true, command: cmd });
    await setup({ home, editors: [], hook: true, command: cmd });
    const pre = read(path.join(home, ".claude", "settings.json")).hooks.PreToolUse;
    expect(pre).toHaveLength(1);
    expect(pre[0].hooks[0].command).toContain("hook");
  });

  it("registers the npm package through npx by default, not absolute paths", async () => {
    await setup({ home, editors: ["cursor"], hook: true });
    expect(read(path.join(home, ".cursor", "mcp.json")).mcpServers.docnexus).toEqual({
      command: "npx",
      args: ["-y", "@kaishj91/docnexus-mcp", "mcp"],
    });
    const pre = read(path.join(home, ".claude", "settings.json")).hooks.PreToolUse;
    expect(pre[0].hooks[0].command).toBe("'npx' '-y' '@kaishj91/docnexus-mcp' 'hook' # docnexus-hook");
  });
});

describe("hook", () => {
  it("nudges only for markdown inside an indexed project", async () => {
    const root = tempCopy();
    await agentIndex(root);
    const inside = JSON.stringify({ tool_input: { file_path: path.join(root, "x.md") }, cwd: root });
    expect(JSON.parse(await hookResponse(inside)).hookSpecificOutput.additionalContext).toContain("prd_impact");
    expect(await hookResponse(JSON.stringify({ tool_input: { file_path: path.join(root, "x.ts") } }))).toBe("");
    expect(await hookResponse(JSON.stringify({ tool_input: { file_path: "/elsewhere/x.md" } }))).toBe("");
    expect(await hookResponse("not json")).toBe("");
  });
});
