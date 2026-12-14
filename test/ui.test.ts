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
