import { describe, expect, it } from "vitest";
import { PACKAGE } from "../src/pkg.js";
import { compareVersions, latestVersion, renderVersionReport, versionReport, type Fetch } from "../src/version.js";

const ok = (version: unknown): Fetch => async () => ({ ok: true, json: async () => ({ version }) });

describe("compareVersions", () => {
  it("compares numerically, not as text", () => {
    expect(compareVersions("0.1.3", "0.1.4")).toBe(-1);
    expect(compareVersions("0.1.10", "0.1.9")).toBe(1);
    expect(compareVersions("1.0.0", "1.0")).toBe(0);
    expect(compareVersions("v0.2.0", "0.1.9")).toBe(1);
  });

  it("sorts a pre-release before its release", () => {
    expect(compareVersions("0.2.0-beta.1", "0.2.0")).toBe(-1);
    expect(compareVersions("0.2.0", "0.2.0-beta.1")).toBe(1);
  });
});

describe("latestVersion", () => {
  it("reads the registry's latest, and returns null instead of throwing", async () => {
    expect(await latestVersion("@scope/pkg", ok("1.2.3"))).toBe("1.2.3");
    expect(await latestVersion("@scope/pkg", ok(42))).toBeNull();
    expect(await latestVersion("@scope/pkg", async () => ({ ok: false, json: async () => ({}) }))).toBeNull();
    expect(await latestVersion("@scope/pkg", async () => { throw new Error("offline"); })).toBeNull();
  });

  it("requests the scoped package with an encoded slash", async () => {
    let seen = "";
    await latestVersion("@scope/pkg", async (url) => { seen = url; return { ok: true, json: async () => ({}) }; });
    expect(seen).toBe("https://registry.npmjs.org/@scope%2Fpkg/latest");
  });
});

describe("versionReport", () => {
  it("reports the installed version from package.json", async () => {
    const r = await versionReport({ offline: true });
    expect(r).toMatchObject({ name: PACKAGE.name, version: PACKAGE.version, latest: null, checked: false, updateAvailable: false });
    expect(renderVersionReport(r)).toContain(`${PACKAGE.name} ${PACKAGE.version}`);
    expect(renderVersionReport(r)).toContain("not checked (--offline)");
  });

  it("says when an update is available and how to apply it", async () => {
    const r = await versionReport({ fetchImpl: ok("99.0.0") });
    expect(r.updateAvailable).toBe(true);
    const text = renderVersionReport(r);
    expect(text).toContain("latest on npm: 99.0.0 (update available)");
    expect(text).toContain(`npm i -g ${PACKAGE.name}@latest`);
    expect(text).toContain("MCP config");
  });

  it("says up to date when the registry matches or is behind (an unpublished local build)", async () => {
    expect(renderVersionReport(await versionReport({ fetchImpl: ok(PACKAGE.version) }))).toContain("(up to date)");
    expect((await versionReport({ fetchImpl: ok("0.0.1") })).updateAvailable).toBe(false);
  });

  it("tolerates an unreachable registry", async () => {
    const r = await versionReport({ fetchImpl: async () => { throw new Error("offline"); } });
    expect(r).toMatchObject({ latest: null, checked: true, updateAvailable: false });
    expect(renderVersionReport(r)).toContain("could not reach the registry");
  });
});
