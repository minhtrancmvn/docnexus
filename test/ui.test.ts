import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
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
});
