import { readFile } from "node:fs/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { createMcpServer } from "../src/mcp.js";
import { tempHome } from "./helpers.js";

async function text(path: string): Promise<string> {
  return readFile(new URL(`../${path}`, import.meta.url), "utf8");
}

interface PackageJson {
  name: string;
  version: string;
  bin: Record<string, string>;
  scripts: { prepack?: string };
}

async function packageJson(): Promise<PackageJson> {
  return JSON.parse(await text("package.json")) as PackageJson;
}

describe("package artifacts", () => {
  it("points the bin named after the package at the built CLI", async () => {
    const pkg = await packageJson();
    const unscoped = pkg.name.replace(/^@[^/]+\//u, "");

    expect(unscoped).toBe("docnexus-mcp");
    expect(pkg.bin[unscoped]).toBe("dist/cli.js");
  });

  it("keeps release metadata synchronized", async () => {
    const pkg = await packageJson();
    const packageLock = JSON.parse(await text("package-lock.json")) as {
      name: string;
      version: string;
      packages: { "": { name: string; version: string } };
    };
    const releaseNotes = await text("RELEASE.md");
    const newestRelease = releaseNotes.match(/^## (\d+\.\d+\.\d+) — \d{4}-\d{2}-\d{2}$/mu)?.[1];

    // Pushes to main publish this version to npm; its release notes must exist first.
    expect(newestRelease).toBe(pkg.version);
    expect(packageLock.name).toBe(pkg.name);
    expect(packageLock.version).toBe(pkg.version);
    expect(packageLock.packages[""].name).toBe(pkg.name);
    expect(packageLock.packages[""].version).toBe(pkg.version);
    expect(pkg.scripts.prepack).toBe("npm run build");
  });

  it("reports the package version as the MCP server version", async () => {
    tempHome();
    const pkg = await packageJson();
    const { server, close } = createMcpServer();
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test", version: "0" });
    try {
      await Promise.all([server.connect(a), client.connect(b)]);
      expect(client.getServerVersion()).toMatchObject({ name: "docnexus", version: pkg.version });
    } finally {
      await client.close();
      close();
    }
  });
});
