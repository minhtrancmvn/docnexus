import { promises as fs } from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import path from "node:path";
import { analyzeDraft } from "./../analyze.js";
import { ProjectCache, ProjectError, checkStaleness } from "./../engine.js";
import { erdData, renderExport } from "./../export.js";
import { readRegistry } from "./../store.js";
import { PAGE } from "./page.js";

const MAX_BODY = 2_000_000;

/**
 * Browser scripts for the ERD view, served from our own dependencies so the UI stays offline.
 * A fixed allowlist: the request path never reaches the filesystem.
 */
const require = createRequire(import.meta.url);
const VENDOR: Record<string, { pkg: string; file: string }> = {
  "/vendor/cytoscape.js": { pkg: "cytoscape", file: "cytoscape.min.js" },
  "/vendor/cytoscape-dagre.js": { pkg: "cytoscape-dagre", file: "cytoscape-dagre.min.js" },
};
const vendorCache = new Map<string, string>();

async function vendorScript(route: string): Promise<string | undefined> {
  const entry = VENDOR[route];
  if (!entry) return undefined;
  let text = vendorCache.get(route);
  if (text === undefined) {
    // Package `exports` hide the dist files, but the main entry sits in the same dist folder.
    text = await fs.readFile(path.join(path.dirname(require.resolve(entry.pkg)), entry.file), "utf8");
    vendorCache.set(route, text);
  }
  return text;
}

function send(res: http.ServerResponse, status: number, body: unknown, type = "application/json"): void {
  res.writeHead(status, { "content-type": type, "cache-control": "no-store", "x-content-type-options": "nosniff" });
  res.end(type === "application/json" ? JSON.stringify(body) : String(body));
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error("Request body too large"));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

/**
 * Local-only companion UI. Binds to loopback and rejects requests whose Host header isn't
 * loopback (DNS rebinding), and non-JSON POSTs (cross-site form posts).
 */
export function createUiServer(): { server: http.Server; close: () => void } {
  const cache = new ProjectCache();

  const server = http.createServer(async (req, res) => {
    try {
      const host = (req.headers.host ?? "").replace(/:\d+$/, "");
      if (!["127.0.0.1", "localhost", "[::1]"].includes(host)) return send(res, 403, { error: "Forbidden host" });
      const url = new URL(req.url ?? "/", "http://localhost");

      if (req.method === "GET" && url.pathname === "/") return send(res, 200, PAGE, "text/html; charset=utf-8");

      if (req.method === "GET" && url.pathname === "/api/projects") {
        return send(res, 200, { projects: await readRegistry() });
      }

      if (req.method === "GET" && url.pathname === "/api/graph") {
        const project = await cache.get(url.searchParams.get("project") ?? undefined);
        const s = await checkStaleness(project);
        return send(res, 200, {
          meta: project.meta,
          stale: s.stale ? { changed: s.changed, added: s.added, removed: s.removed } : null,
          nodes: project.graph.mapNodes((_id, a) => a),
          edges: project.graph.mapEdges((_k, a, source, target) => ({ source, target, ...a })),
        });
      }

      if (req.method === "GET" && url.pathname === "/api/erd") {
        const project = await cache.get(url.searchParams.get("project") ?? undefined);
        return send(res, 200, erdData(project));
      }

      if (req.method === "GET" && url.pathname === "/api/erd.mmd") {
        const project = await cache.get(url.searchParams.get("project") ?? undefined);
        const entities = url.searchParams.getAll("entity");
        const depth = Math.min(10, Math.max(0, Number(url.searchParams.get("depth")) || 0));
        return send(res, 200, renderExport(project, "erd", { entities: entities.length ? entities : undefined, depth }).content, "text/plain; charset=utf-8");
      }

      if (req.method === "GET" && url.pathname in VENDOR) {
        return send(res, 200, (await vendorScript(url.pathname)) ?? "", "text/javascript; charset=utf-8");
      }

      if (req.method === "POST" && url.pathname === "/api/analyze") {
        if (!(req.headers["content-type"] ?? "").startsWith("application/json")) return send(res, 415, { error: "Expected application/json" });
        const body = JSON.parse(await readBody(req)) as { project?: string; text?: string; path?: string };
        if (!body.text?.trim()) return send(res, 400, { error: "Paste some PRD text first." });
        const project = await cache.get(body.project);
        return send(res, 200, await analyzeDraft(project, { text: body.text, path: body.path }));
      }

      send(res, 404, { error: "Not found" });
    } catch (err) {
      const status = err instanceof ProjectError ? 400 : err instanceof SyntaxError ? 400 : 500;
      send(res, status, { error: (err as Error).message });
    }
  });
  return { server, close: () => cache.close() };
}

export async function runUi(port: number): Promise<http.Server> {
  const { server } = createUiServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  return server;
}
