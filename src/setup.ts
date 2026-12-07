import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PACKAGE } from "./pkg.js";
import { readRegistry } from "./store.js";

export type EditorId = "claude" | "cursor" | "vscode" | "kiro";

interface EditorSpec {
  id: EditorId;
  label: string;
  /** Config file holding MCP servers. */
  file: (home: string) => string;
  /** JSON key under which servers live. */
  key: "mcpServers" | "servers";
  /** Directory whose existence means the editor is installed. */
  detect: (home: string) => string;
  /** Extra fields for the server entry. */
  entryExtras?: Record<string, unknown>;
}

const vscodeUser = (home: string) =>
  process.platform === "darwin"
    ? path.join(home, "Library", "Application Support", "Code", "User")
    : path.join(home, ".config", "Code", "User");

export const EDITORS: EditorSpec[] = [
  { id: "claude", label: "Claude Code", file: (h) => path.join(h, ".claude.json"), key: "mcpServers", detect: (h) => path.join(h, ".claude"), entryExtras: { type: "stdio" } },
  { id: "cursor", label: "Cursor", file: (h) => path.join(h, ".cursor", "mcp.json"), key: "mcpServers", detect: (h) => path.join(h, ".cursor") },
  { id: "vscode", label: "VS Code", file: (h) => path.join(vscodeUser(h), "mcp.json"), key: "servers", detect: vscodeUser, entryExtras: { type: "stdio" } },
  { id: "kiro", label: "Kiro", file: (h) => path.join(h, ".kiro", "settings", "mcp.json"), key: "mcpServers", detect: (h) => path.join(h, ".kiro") },
];

export const SERVER_NAME = "docnexus";
const BACKUP_SUFFIX = ".docnexus-backup";

export interface SetupOptions {
  home?: string;
  /** Subset of editors. Default: every detected editor. */
  editors?: EditorId[];
  /** Also install the Claude Code PreToolUse hook. */
  hook?: boolean;
  dryRun?: boolean;
  /** Command that starts the stdio server. Default: `npx -y <package> mcp`. */
  command?: { command: string; args: string[] };
}

export interface Action {
  editor: string;
  file: string;
  change: "added" | "updated" | "unchanged" | "removed" | "skipped";
  detail?: string;
}

/**
 * Start the server through npx by package name, not by absolute path. Absolute paths to the
 * Node binary and to this copy of cli.js break when the npx cache is cleared or Node is upgraded,
 * and they keep editors on the copy that ran setup. `mcp` stays last: hookCommand replaces it.
 */
export function defaultCommand(): { command: string; args: string[] } {
  return { command: "npx", args: ["-y", PACKAGE.name, "mcp"] };
}

async function exists(p: string): Promise<boolean> {
  return fs.stat(p).then(() => true, () => false);
}

async function readJsonLoose(file: string): Promise<Record<string, unknown> | null> {
  let raw: string;
  try {
    raw = await fs.readFile(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
  if (raw.trim() === "") return {};
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    // Never rewrite a config we can't parse (JSONC with comments, for example).
    throw new Error(`${file} is not plain JSON; add the "${SERVER_NAME}" server by hand to avoid losing comments.`);
  }
}

async function writeWithBackup(file: string, data: unknown): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const backup = file + BACKUP_SUFFIX;
  if ((await exists(file)) && !(await exists(backup))) await fs.copyFile(file, backup);
  const tmp = `${file}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(data, null, 2) + "\n", "utf8");
  await fs.rename(tmp, file);
}

function pickEditors(ids?: EditorId[]): EditorSpec[] {
  if (!ids) return EDITORS;
  const unknown = ids.filter((i) => !EDITORS.some((e) => e.id === i));
  if (unknown.length) throw new Error(`Unknown editor(s): ${unknown.join(", ")}. Choose from: ${EDITORS.map((e) => e.id).join(", ")}`);
  return EDITORS.filter((e) => ids.includes(e.id));
}

export async function setup(opts: SetupOptions = {}): Promise<Action[]> {
  const home = opts.home ?? os.homedir();
  const cmd = opts.command ?? defaultCommand();
  const actions: Action[] = [];

  for (const ed of pickEditors(opts.editors)) {
    const file = ed.file(home);
    // Explicitly requested editors are configured even if not detected; auto mode skips missing ones.
    if (!opts.editors && !(await exists(ed.detect(home)))) {
      actions.push({ editor: ed.label, file, change: "skipped", detail: "not detected" });
      continue;
    }
    const config = (await readJsonLoose(file)) ?? {};
    const servers = (config[ed.key] as Record<string, unknown> | undefined) ?? {};
    const entry = { ...ed.entryExtras, command: cmd.command, args: cmd.args };
    const had = SERVER_NAME in servers;
    const same = JSON.stringify(servers[SERVER_NAME]) === JSON.stringify(entry);
    if (same) {
      actions.push({ editor: ed.label, file, change: "unchanged" });
      continue;
    }
    config[ed.key] = { ...servers, [SERVER_NAME]: entry };
    if (!opts.dryRun) await writeWithBackup(file, config);
    actions.push({ editor: ed.label, file, change: had ? "updated" : "added" });
  }

  if (opts.hook) actions.push(await installHook(home, cmd, Boolean(opts.dryRun)));
  return actions;
}

// ---- Claude Code hook -------------------------------------------------------

const HOOK_MARK = "docnexus-hook";

function hookCommand(cmd: { command: string; args: string[] }): string {
  const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
  return [cmd.command, ...cmd.args.slice(0, -1), "hook"].map(quote).join(" ") + ` # ${HOOK_MARK}`;
}

interface HookGroup {
  matcher?: string;
  hooks?: { type: string; command: string }[];
}

async function installHook(home: string, cmd: { command: string; args: string[] }, dryRun: boolean): Promise<Action> {
  const file = path.join(home, ".claude", "settings.json");
  const settings = (await readJsonLoose(file)) ?? {};
  const hooks = (settings.hooks as Record<string, HookGroup[]> | undefined) ?? {};
  const pre = hooks.PreToolUse ?? [];
  const wanted = hookCommand(cmd);
  const existing = pre.find((g) => g.hooks?.some((h) => h.command.includes(HOOK_MARK)));
  if (existing?.hooks?.some((h) => h.command === wanted)) {
    return { editor: "Claude Code hook", file, change: "unchanged" };
  }
  const without = pre.filter((g) => !g.hooks?.some((h) => h.command.includes(HOOK_MARK)));
  without.push({ matcher: "Edit|Write|MultiEdit", hooks: [{ type: "command", command: wanted }] });
  settings.hooks = { ...hooks, PreToolUse: without };
  if (!dryRun) await writeWithBackup(file, settings);
  return { editor: "Claude Code hook", file, change: existing ? "updated" : "added" };
}

/** Reverse `setup`. Reports what it would do unless `force` is set. */
export async function uninstall(opts: { home?: string; editors?: EditorId[]; force?: boolean } = {}): Promise<Action[]> {
  const home = opts.home ?? os.homedir();
  const actions: Action[] = [];
  for (const ed of pickEditors(opts.editors)) {
    const file = ed.file(home);
    const config = await readJsonLoose(file).catch(() => null);
    const servers = config?.[ed.key] as Record<string, unknown> | undefined;
    if (!config || !servers || !(SERVER_NAME in servers)) continue;
    const { [SERVER_NAME]: _gone, ...rest } = servers;
    config[ed.key] = rest;
    if (opts.force) await writeWithBackup(file, config);
    actions.push({ editor: ed.label, file, change: "removed" });
  }

  const settingsFile = path.join(home, ".claude", "settings.json");
  const settings = await readJsonLoose(settingsFile).catch(() => null);
  const hooks = settings?.hooks as Record<string, HookGroup[]> | undefined;
  if (settings && hooks?.PreToolUse?.some((g) => g.hooks?.some((h) => h.command.includes(HOOK_MARK)))) {
    hooks.PreToolUse = hooks.PreToolUse.filter((g) => !g.hooks?.some((h) => h.command.includes(HOOK_MARK)));
    if (hooks.PreToolUse.length === 0) delete hooks.PreToolUse;
    if (opts.force) await writeWithBackup(settingsFile, settings);
    actions.push({ editor: "Claude Code hook", file: settingsFile, change: "removed" });
  }
  return actions;
}

// ---- Hook runtime -----------------------------------------------------------

/**
 * Claude Code PreToolUse handler. Given the hook's stdin JSON, return the JSON to print:
 * a reminder to run prd_impact when the edited file is a markdown doc inside an indexed project.
 */
export async function hookResponse(stdin: string): Promise<string> {
  let input: { tool_input?: { file_path?: string }; cwd?: string };
  try {
    input = JSON.parse(stdin);
  } catch {
    return "";
  }
  const target = input.tool_input?.file_path;
  if (!target || !target.toLowerCase().endsWith(".md")) return "";
  const abs = path.resolve(input.cwd ?? process.cwd(), target);
  const project = (await readRegistry().catch(() => [])).find((p) => abs === p.path || abs.startsWith(p.path + path.sep));
  if (!project) return "";
  return JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      additionalContext: `This file is in the DocNexus-indexed PRD project "${project.name}". Before editing it, run prd_impact (project: "${project.name}") on the entities it touches and review HIGH-severity connections.`,
    },
  });
}
