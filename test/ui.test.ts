import http from "node:http";
import vm from "node:vm";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PAGE } from "../src/ui/page.js";
import { createUiServer } from "../src/ui/server.js";
import { agentIndex, tempCopy, tempHome } from "./helpers.js";

let close: () => void;
let port: number;

beforeEach(async () => {
  tempHome();
  await agentIndex(tempCopy());
  const ui = createUiServer();
  await new Promise<void>((r) => ui.server.listen(0, "127.0.0.1", r));
  port = (ui.server.address() as AddressInfo).port;
  close = () => {
    ui.close();
    ui.server.close();
  };
});
afterEach(() => close());

function request(method: string, path: string, opts: { body?: string; headers?: Record<string, string> } = {}) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method, path, headers: { host: `127.0.0.1:${port}`, ...opts.headers } }, (res) => {
      let b = "";
      res.on("data", (c) => (b += c));
      res.on("end", () => resolve({ status: res.statusCode!, body: b }));
    });
    req.on("error", reject);
    req.end(opts.body);
  });
}

describe("ui server", () => {
  it("serves the page, projects, graph and analysis", async () => {
    expect((await request("GET", "/")).body).toContain("<canvas");
    const projects = JSON.parse((await request("GET", "/api/projects")).body);
    expect(projects.projects).toHaveLength(1);
    const graph = JSON.parse((await request("GET", "/api/graph")).body);
    expect(graph.nodes.length).toBeGreaterThan(5);
    expect(graph.stale).toBeNull();

    const res = await request("POST", "/api/analyze", {
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "Change Walker.timeslot to 60 minutes." }),
    });
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body).severity).toBe("HIGH");
  });

  it("serves ERD data, a scoped Mermaid download and the vendored graph scripts", async () => {
    const res = await request("GET", "/api/erd");
    expect(res.status).toBe(200);
    const erd = JSON.parse(res.body);
    const walker = erd.entities.find((e: { name: string }) => e.name === "Walker");
    expect(walker.attributes.length).toBeGreaterThan(0);
    expect(walker.attributes[0]).toEqual(expect.objectContaining({ name: expect.any(String), type: expect.any(String) }));
    expect(walker.definedIn.length).toBeGreaterThan(0);
    const ids = new Set(erd.entities.map((e: { id: string }) => e.id));
    for (const r of erd.relations) {
      expect(ids.has(r.source)).toBe(true);
      expect(ids.has(r.target)).toBe(true);
    }

    const all = await request("GET", "/api/erd.mmd");
    expect(all.status).toBe(200);
    expect(all.body.startsWith("erDiagram")).toBe(true);
    const scoped = await request("GET", "/api/erd.mmd?entity=Walker&depth=0");
    expect(scoped.body).toContain("Walker");
    expect(scoped.body.length).toBeLessThanOrEqual(all.body.length);

    const cy = await request("GET", "/vendor/cytoscape.js");
    expect(cy.status).toBe(200);
    expect(cy.body).toContain("cytoscape");
    const dagre = await request("GET", "/vendor/cytoscape-dagre.js");
    expect(dagre.status).toBe(200);
    expect(dagre.body).toContain("dagre");
    expect((await request("GET", "/vendor/../package.json")).status).toBe(404);
    expect((await request("GET", "/vendor/other.js")).status).toBe(404);
  });

  it("rejects foreign Host headers, non-JSON posts and empty drafts", async () => {
    expect((await request("GET", "/api/projects", { headers: { host: "evil.example" } })).status).toBe(403);
    expect((await request("POST", "/api/analyze", { headers: { "content-type": "text/plain" }, body: "x" })).status).toBe(415);
    const empty = await request("POST", "/api/analyze", { headers: { "content-type": "application/json" }, body: JSON.stringify({ text: " " }) });
    expect(empty.status).toBe(400);
    expect((await request("GET", "/nope")).status).toBe(404);
  });

  it("page is self-contained, compiles, and has its landmarks", () => {
    // The only absolute URL allowed is the SVG namespace inside the inline favicon.
    const urls = (PAGE.match(/https?:\/\/[^\s"')<]+/g) ?? []).filter((u) => !u.startsWith("http://www.w3.org/2000/svg"));
    expect(urls).toEqual([]);
    expect(PAGE).not.toMatch(/<link[^>]+rel="stylesheet"|<script[^>]+src=|@import|url\(http/);
    const script = PAGE.match(/<script>([\s\S]*)<\/script>/)![1]!;
    expect(() => new vm.Script(script)).not.toThrow();
    for (const id of ["project", "draft", "go", "results", "graph", "legend", "detail", "led"]) expect(PAGE).toContain(`id="${id}"`);
    for (const id of ["tab-erd", "erd-view", "cy", "erd-q", "erd-list", "erd-detail", "erd-fields"]) expect(PAGE).toContain(`id="${id}"`);
    // Graph libraries load lazily from our own server, never from another origin.
    expect([...PAGE.matchAll(/loadScript\("([^"]+)"\)/g)].map((m) => m[1])).toEqual(["/vendor/cytoscape.js", "/vendor/cytoscape-dagre.js"]);
    expect(PAGE).toContain("prefers-reduced-motion");
    expect(PAGE).toContain("Escape");
  });

  it("page's esc() neutralizes markup in PRD titles, paths and names", () => {
    const script = PAGE.match(/<script>([\s\S]*)<\/script>/)![1]!;
    const line = script.split("\n").find((l) => l.startsWith("var esc = "))!;
    const esc = vm.runInNewContext(`${line}; esc`) as (s: unknown) => string;
    expect(esc('<img src=x onerror="alert(1)">')).toBe("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
    expect(esc(`a'b&c`)).toBe("a&#39;b&amp;c");
    expect(esc(null)).toBe("");
    expect(esc(42)).toBe("42");
  });
});
