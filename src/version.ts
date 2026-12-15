import { PACKAGE } from "./pkg.js";

/** Compare dotted versions numerically: -1 if a < b, 0 if equal, 1 if a > b. A pre-release tag sorts before its release. */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) => {
    const [core = "", pre] = v.trim().replace(/^v/, "").split("-", 2);
    return { nums: core.split(".").map((n) => Number.parseInt(n, 10) || 0), pre };
  };
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < Math.max(x.nums.length, y.nums.length); i++) {
    const d = (x.nums[i] ?? 0) - (y.nums[i] ?? 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  if (x.pre && !y.pre) return -1;
  if (!x.pre && y.pre) return 1;
  return 0;
}

export type Fetch = (url: string, init?: { signal?: AbortSignal }) => Promise<{ ok: boolean; json(): Promise<unknown> }>;

/** Latest published version, or null if the registry can't be reached in time. Never throws. */
export async function latestVersion(name: string, fetchImpl: Fetch = fetch as unknown as Fetch, timeoutMs = 4000): Promise<string | null> {
  try {
    const res = await fetchImpl(`https://registry.npmjs.org/${name.replace("/", "%2F")}/latest`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return null;
    const body = (await res.json()) as { version?: unknown };
    return typeof body.version === "string" ? body.version : null;
  } catch {
    return null;
  }
}

export interface VersionReport {
  name: string;
  version: string;
  node: string;
  /** null when not checked (--offline) or the registry was unreachable. */
  latest: string | null;
  checked: boolean;
  updateAvailable: boolean;
}

export async function versionReport(opts: { offline?: boolean; fetchImpl?: Fetch; timeoutMs?: number } = {}): Promise<VersionReport> {
  const latest = opts.offline ? null : await latestVersion(PACKAGE.name, opts.fetchImpl, opts.timeoutMs);
  return {
    name: PACKAGE.name,
    version: PACKAGE.version,
    node: process.version,
    latest,
    checked: !opts.offline,
    updateAvailable: latest !== null && compareVersions(PACKAGE.version, latest) < 0,
  };
}

export function renderVersionReport(r: VersionReport): string {
  const lines = [`${r.name} ${r.version}`, `node ${r.node}`];
  if (!r.checked) lines.push("latest on npm: not checked (--offline)");
  else if (r.latest === null) lines.push("latest on npm: could not reach the registry");
  else if (r.updateAvailable) {
    lines.push(
      `latest on npm: ${r.latest} (update available)`,
      "",
      "Update:",
      `  npm i -g ${r.name}@latest        # the docnexus command in your terminal`,
      `  use ${r.name}@latest in your MCP config's npx args, then restart the server`,
    );
  } else lines.push(`latest on npm: ${r.latest} (up to date)`);
  return lines.join("\n");
}
