import { execFile, spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { PACKAGE } from "./pkg.js";
import { EDITORS, SERVER_NAME } from "./setup.js";
import { renderVersionReport, versionReport, type VersionReport } from "./version.js";

/**
 * `docnexus update`. It only ever runs one command: `npm install -g <this package>@latest`,
 * and only when this copy is a global install. Any other install gets instructions instead, because
 * running npm somewhere else (a project, an npx cache, a source checkout) would not update what the
 * user is actually running.
 */

export type InstallKind = "global" | "npx" | "local" | "source" | "unknown";

/** Classify an install from real (symlink-resolved) paths. Pure, so it can be tested without npm. */
export function classifyInstall(pkgDir: string, globalRoot: string | null, hasGit: boolean): InstallKind {
  const sep = path.sep;
  if (pkgDir.includes(`${sep}_npx${sep}`)) return "npx";
  if (globalRoot && pkgDir.startsWith(globalRoot + sep)) return "global";
  // A linked global install resolves to the repo it was linked from, so check for a checkout before node_modules.
  if (hasGit) return "source";
  if (pkgDir.includes(`${sep}node_modules${sep}`)) return "local";
  return "unknown";
}

export interface UpdatePlan {
  kind: InstallKind;
  /** Set only for a global install: the one command `update` will run. */
  command?: { file: string; args: string[] };
  display?: string;
  advice: string;
}

export function planUpdate(kind: InstallKind, name = PACKAGE.name): UpdatePlan {
  const spec = `${name}@latest`;
  switch (kind) {
    case "global":
      return { kind, command: { file: "npm", args: ["install", "-g", spec] }, display: `npm install -g ${spec}`, advice: "" };
    case "npx":
      return { kind, advice: `This copy is running through npx, so there is nothing installed to update. Use ${spec} in the npx args of your MCP config; npx then looks up the latest release each time the server starts.` };
    case "local":
      return { kind, advice: `This copy is installed inside a project. In that project, run: npm install ${spec}` };
    case "source":
      return { kind, advice: "This is a source checkout. Update it with: git pull && npm install && npm run build" };
    default:
      return { kind, advice: `Could not tell how this copy was installed. If it is a global install, run: npm install -g ${spec}` };
  }
}

// ---- MCP config hints (read only) ------------------------------------------

export interface ConfigHint {
  editor: string;
  file: string;
  problem: string;
  fix: string;
}

/**
 * Look for docnexus entries in editor MCP configs that launch the package through npx without
 * `@latest`. Reads only; never edits a config.
 */
export async function findConfigHints(home = os.homedir(), name = PACKAGE.name): Promise<ConfigHint[]> {
  const hints: ConfigHint[] = [];
  for (const ed of EDITORS) {
    const file = ed.file(home);
    let config: Record<string, unknown>;
    try {
      config = JSON.parse(await fs.readFile(file, "utf8")) as Record<string, unknown>;
    } catch {
      continue;
    }
    const entry = (config[ed.key] as Record<string, { command?: unknown; args?: unknown }> | undefined)?.[SERVER_NAME];
    if (!entry || typeof entry.command !== "string" || !Array.isArray(entry.args)) continue;
    if (path.basename(entry.command).replace(/\.cmd$/, "") !== "npx") continue;
    const spec = entry.args.find((a): a is string => typeof a === "string" && (a === name || a.startsWith(`${name}@`)));
    if (!spec) continue;
    const tag = spec.slice(name.length + 1);
    if (spec === name) {
      hints.push({ editor: ed.label, file, problem: "launches the package through npx without a version tag, so npx may keep running an older copy it already has", fix: `change "${name}" to "${name}@latest" in args` });
    } else if (/^\d/.test(tag)) {
      hints.push({ editor: ed.label, file, problem: `is pinned to ${tag}`, fix: `change "${spec}" to "${name}@latest" in args to follow new releases` });
    }
  }
  return hints;
}

// ---- Running ---------------------------------------------------------------

const npmFile = process.platform === "win32" ? "npm.cmd" : "npm";

function capture(file: string, args: string[]): Promise<string | null> {
  return new Promise((resolve) => {
    // shell only on Windows, where npm is a .cmd file; the arguments are constants, never user input.
    execFile(file, args, { timeout: 15_000, shell: process.platform === "win32" }, (err, stdout) => resolve(err ? null : String(stdout).trim()));
  });
}

async function realpathOr(p: string): Promise<string> {
  return fs.realpath(p).catch(() => p);
}

export interface InstallInfo {
  kind: InstallKind;
  pkgDir: string;
  globalRoot: string | null;
}

/** Work out how this running copy was installed. */
export async function detectInstall(): Promise<InstallInfo> {
  const pkgDir = await realpathOr(fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, ""));
  const rootOut = await capture(npmFile, ["root", "-g"]);
  const globalRoot = rootOut ? await realpathOr(rootOut) : null;
  const hasGit = await fs.stat(path.join(pkgDir, ".git")).then(() => true, () => false);
  return { kind: classifyInstall(pkgDir, globalRoot, hasGit), pkgDir, globalRoot };
}

function runInherit(command: { file: string; args: string[] }): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn(command.file === "npm" ? npmFile : command.file, command.args, { stdio: "inherit", shell: process.platform === "win32" });
    child.on("error", () => resolve(127));
    child.on("close", (code) => resolve(code ?? 1));
  });
}

async function askYesNo(question: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return /^y(es)?$/i.test((await rl.question(question)).trim());
  } finally {
    rl.close();
  }
}

export interface UpdateOptions {
  yes?: boolean;
  dryRun?: boolean;
}

export interface UpdateDeps {
  report?: () => Promise<VersionReport>;
  detect?: () => Promise<InstallInfo>;
  configHints?: () => Promise<ConfigHint[]>;
  isTTY?: boolean;
  confirm?: (question: string) => Promise<boolean>;
  run?: (command: { file: string; args: string[] }) => Promise<number>;
  /** Version on disk after the install, to confirm it worked. */
  installedVersion?: (info: InstallInfo) => Promise<string | null>;
  log?: (line: string) => void;
}

/** Returns the process exit code. */
export async function runUpdate(opts: UpdateOptions = {}, deps: UpdateDeps = {}): Promise<number> {
  const log = deps.log ?? ((l: string) => console.log(l));
  const report = await (deps.report ?? (() => versionReport()))();

  const hints = await (deps.configHints ?? (() => findConfigHints()))();
  const printHints = () => {
    for (const h of hints) log(`Heads up: your ${h.editor} MCP config (${h.file}) ${h.problem}. To fix: ${h.fix}, then restart the server.`);
  };

  if (report.latest === null) {
    log(renderVersionReport(report));
    log("\nCould not check for updates (offline, or the registry did not answer). Try again later.");
    return 1;
  }
  if (!report.updateAvailable) {
    log(`${report.name} ${report.version} is up to date.`);
    printHints();
    return 0;
  }

  const info = await (deps.detect ?? detectInstall)();
  const plan = planUpdate(info.kind, report.name);
  log(`${report.name}: ${report.version} -> ${report.latest}`);

  if (!plan.command) {
    log(`\n${plan.advice}`);
    printHints();
    return 0;
  }

  log(`\nThis will run: ${plan.display}`);
  if (opts.dryRun) {
    log("Dry run: nothing was changed.");
    printHints();
    return 0;
  }
  if (!opts.yes) {
    const tty = deps.isTTY ?? Boolean(process.stdin.isTTY && process.stdout.isTTY);
    if (!tty) {
      log("Not a terminal, so I will not run it without confirmation. Re-run with --yes, or run the command above yourself.");
      return 1;
    }
    if (!(await (deps.confirm ?? askYesNo)("Run it now? [y/N] "))) {
      log("Cancelled. Nothing was changed.");
      return 0;
    }
  }

  const code = await (deps.run ?? runInherit)(plan.command);
  if (code !== 0) {
    log(`\nnpm exited with code ${code}. Nothing else was changed.`);
    if (code === 127) log("Could not start npm. Is it on your PATH?");
    else log("If this was a permissions error (EACCES), fix the npm global prefix permissions or use a Node version manager; avoid running npm with sudo.");
    return code;
  }

  const now = await (deps.installedVersion ?? readInstalledVersion)(info);
  log(now ? `\nUpdated to ${now}.` : "\nUpdated.");
  log("Restart your editor's docnexus MCP server, and any running `docnexus ui`, to use the new version.");
  printHints();
  return 0;
}

async function readInstalledVersion(info: InstallInfo): Promise<string | null> {
  if (!info.globalRoot) return null;
  try {
    const pkg = JSON.parse(await fs.readFile(path.join(info.globalRoot, ...PACKAGE.name.split("/"), "package.json"), "utf8")) as { version?: string };
    return pkg.version ?? null;
  } catch {
    return null;
  }
}
