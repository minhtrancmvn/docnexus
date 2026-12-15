import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PACKAGE } from "../src/pkg.js";
import { classifyInstall, findConfigHints, planUpdate, runUpdate, type InstallInfo, type UpdateDeps } from "../src/update.js";
import type { VersionReport } from "../src/version.js";

const sep = path.sep;
const NAME = PACKAGE.name;
const report = (over: Partial<VersionReport> = {}): VersionReport => ({ name: NAME, version: "0.1.3", node: "v22", latest: "0.1.4", checked: true, updateAvailable: true, ...over });
const info = (kind: InstallInfo["kind"]): InstallInfo => ({ kind, pkgDir: "/x", globalRoot: "/g" });

describe("classifyInstall", () => {
  const g = `${sep}opt${sep}lib${sep}node_modules`;
  it("recognizes each way the tool can be installed", () => {
    expect(classifyInstall(`${g}${sep}@kaishj91${sep}docnexus-mcp`, g, false)).toBe("global");
    expect(classifyInstall(`${sep}home${sep}.npm${sep}_npx${sep}abc${sep}node_modules${sep}@kaishj91${sep}docnexus-mcp`, g, false)).toBe("npx");
    expect(classifyInstall(`${sep}proj${sep}node_modules${sep}@kaishj91${sep}docnexus-mcp`, g, false)).toBe("local");
    expect(classifyInstall(`${sep}code${sep}docnexus`, g, true)).toBe("source");
    expect(classifyInstall(`${sep}somewhere${sep}docnexus`, g, false)).toBe("unknown");
  });

  it("treats a linked global install as a source checkout, and a similarly named folder as not global", () => {
    // npm link resolves to the repo, which sits outside the global root.
    expect(classifyInstall(`${sep}code${sep}docnexus`, g, true)).toBe("source");
    expect(classifyInstall(`${g}-other${sep}docnexus-mcp`, g, false)).not.toBe("global");
    expect(classifyInstall(`${sep}a${sep}b`, null, false)).toBe("unknown");
  });
});

describe("planUpdate", () => {
  it("only a global install gets a command, and it is exactly npm install -g <name>@latest", () => {
    const g = planUpdate("global");
    expect(g.command).toEqual({ file: "npm", args: ["install", "-g", `${NAME}@latest`] });
    for (const kind of ["npx", "local", "source", "unknown"] as const) {
      const p = planUpdate(kind);
      expect(p.command).toBeUndefined();
      expect(p.advice.length).toBeGreaterThan(10);
    }
    expect(planUpdate("npx").advice).toContain("@latest");
    expect(planUpdate("source").advice).toContain("git pull");
  });
});

describe("findConfigHints", () => {
  const home = () => mkdtempSync(path.join(os.tmpdir(), "dn-home-"));
  const write = (h: string, rel: string, data: unknown) => {
    const f = path.join(h, rel);
    mkdirSync(path.dirname(f), { recursive: true });
    writeFileSync(f, JSON.stringify(data));
  };

  it("flags an unpinned or pinned npx entry, and leaves @latest and non-npx entries alone", async () => {
    const h = home();
    write(h, ".kiro/settings/mcp.json", { mcpServers: { docnexus: { command: "npx", args: ["-y", NAME, "mcp"] } } });
    write(h, ".claude.json", { mcpServers: { docnexus: { command: "npx", args: ["-y", `${NAME}@latest`, "mcp"] } } });
    write(h, ".cursor/mcp.json", { mcpServers: { docnexus: { command: "npx", args: ["-y", `${NAME}@0.1.2`, "mcp"] } } });
    const hints = await findConfigHints(h);
    expect(hints.map((x) => x.editor).sort()).toEqual(["Cursor", "Kiro"]);
    expect(hints.find((x) => x.editor === "Kiro")!.fix).toContain(`${NAME}@latest`);
    expect(hints.find((x) => x.editor === "Cursor")!.problem).toContain("pinned to 0.1.2");

    const h2 = home();
    write(h2, ".kiro/settings/mcp.json", { mcpServers: { docnexus: { command: "node", args: ["/x/cli.js", "mcp"] }, other: { command: "npx", args: [NAME] } } });
    expect(await findConfigHints(h2)).toEqual([]);
  });

  it("ignores missing, unreadable, or odd config files", async () => {
    const h = home();
    mkdirSync(path.join(h, ".cursor"), { recursive: true });
    writeFileSync(path.join(h, ".cursor", "mcp.json"), "{ // comment");
    write(h, ".kiro/settings/mcp.json", { mcpServers: { docnexus: { command: 5, args: "no" } } });
    expect(await findConfigHints(h)).toEqual([]);
  });
});

describe("runUpdate", () => {
  const base = (over: UpdateDeps = {}): { deps: UpdateDeps; out: string[]; ran: { file: string; args: string[] }[] } => {
    const out: string[] = [];
    const ran: { file: string; args: string[] }[] = [];
    return {
      out,
      ran,
      deps: { report: async () => report(), detect: async () => info("global"), configHints: async () => [], isTTY: true, confirm: async () => true, run: async (c) => (ran.push(c), 0), installedVersion: async () => "0.1.4", log: (l) => out.push(l), ...over },
    };
  };

  it("does nothing when already up to date, and when the registry is unreachable", async () => {
    let t = base({ report: async () => report({ updateAvailable: false, latest: "0.1.3" }) });
    expect(await runUpdate({}, t.deps)).toBe(0);
    expect(t.out.join("\n")).toContain("is up to date");
    expect(t.ran).toEqual([]);

    t = base({ report: async () => report({ latest: null, updateAvailable: false }) });
    expect(await runUpdate({}, t.deps)).toBe(1);
    expect(t.out.join("\n")).toContain("Could not check for updates");
    expect(t.ran).toEqual([]);
  });

  it("runs npm install -g after confirmation, then reports the new version", async () => {
    const t = base();
    expect(await runUpdate({}, t.deps)).toBe(0);
    expect(t.ran).toEqual([{ file: "npm", args: ["install", "-g", `${NAME}@latest`] }]);
    const text = t.out.join("\n");
    expect(text).toContain("0.1.3 -> 0.1.4");
    expect(text).toContain("Updated to 0.1.4.");
    expect(text).toContain("Restart");
  });

  it("asks first: a no changes nothing, and a non-terminal refuses without --yes", async () => {
    let t = base({ confirm: async () => false });
    expect(await runUpdate({}, t.deps)).toBe(0);
    expect(t.ran).toEqual([]);
    expect(t.out.join("\n")).toContain("Cancelled");

    t = base({ isTTY: false });
    expect(await runUpdate({}, t.deps)).toBe(1);
    expect(t.ran).toEqual([]);
    expect(t.out.join("\n")).toContain("--yes");

    t = base({ isTTY: false });
    expect(await runUpdate({ yes: true }, t.deps)).toBe(0);
    expect(t.ran).toHaveLength(1);
  });

  it("--dry-run shows the command and changes nothing, even with --yes", async () => {
    const t = base();
    expect(await runUpdate({ dryRun: true, yes: true }, t.deps)).toBe(0);
    expect(t.ran).toEqual([]);
    expect(t.out.join("\n")).toContain(`npm install -g ${NAME}@latest`);
  });

  it("never runs npm for a non-global install, and says what to do instead", async () => {
    for (const kind of ["npx", "local", "source", "unknown"] as const) {
      const t = base({ detect: async () => info(kind) });
      expect(await runUpdate({ yes: true }, t.deps)).toBe(0);
      expect(t.ran).toEqual([]);
      expect(t.out.join("\n")).toContain(planUpdate(kind).advice);
    }
  });

  it("returns npm's exit code and explains a failed install", async () => {
    const t = base({ run: async () => 243 });
    expect(await runUpdate({ yes: true }, t.deps)).toBe(243);
    expect(t.out.join("\n")).toContain("EACCES");
    expect(t.out.join("\n")).not.toContain("Updated");
    const missing = base({ run: async () => 127 });
    await runUpdate({ yes: true }, missing.deps);
    expect(missing.out.join("\n")).toContain("Could not start npm");
  });

  it("prints config hints without touching any config", async () => {
    const hint = { editor: "Kiro", file: "/h/.kiro/settings/mcp.json", problem: "launches the package through npx without a version tag", fix: 'change "x" to "x@latest" in args' };
    const t = base({ configHints: async () => [hint] });
    await runUpdate({ yes: true }, t.deps);
    expect(t.out.join("\n")).toContain("Heads up: your Kiro MCP config");
    const upToDate = base({ report: async () => report({ updateAvailable: false }), configHints: async () => [hint] });
    await runUpdate({}, upToDate.deps);
    expect(upToDate.out.join("\n")).toContain("Heads up");
  });
});
