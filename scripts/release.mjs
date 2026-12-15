#!/usr/bin/env node
// Decides the next release for the release workflow, writes its notes, and applies the version bump.
//
//   node scripts/release.mjs plan   [--out plan.json] [--github-output file] [--summary file] [--npm-version x.y.z]
//   node scripts/release.mjs apply  --plan plan.json
//   node scripts/release.mjs notes  --version x.y.z
//
// The logic is plain functions, exported and unit-tested; the commands only gather input from git and npm.
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

// ---- Versions ------------------------------------------------------------------------------------------------

export function parseVersion(v) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(v).trim());
  if (!m) throw new Error(`Not a plain x.y.z version: "${v}"`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

export function compareVersions(a, b) {
  const x = parseVersion(a);
  const y = parseVersion(b);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return 0;
}

export function bumpVersion(v, level) {
  const [major, minor, patch] = parseVersion(v);
  if (level === "major") return `${major + 1}.0.0`;
  if (level === "minor") return `${major}.${minor + 1}.0`;
  return `${major}.${minor}.${patch + 1}`;
}

// ---- Commits -------------------------------------------------------------------------------------------------

const BREAKING_SUBJECT = /^\w+(\([^)]*\))?!:/;
const FEAT_SUBJECT = /^feat(\([^)]*\))?!?:/;
const NOISE_SUBJECT = /^(merge\b|Merge )|^chore\(release\):/;

/**
 * The bump level the commits ask for. Before 1.0 a breaking change bumps the minor and everything
 * else the patch (this project has shipped features as patch releases); from 1.0 on, breaking is
 * major, a feature is minor, and everything else is patch.
 */
export function bumpLevel(commits, baseVersion) {
  const [major] = parseVersion(baseVersion);
  const breaking = commits.some((c) => BREAKING_SUBJECT.test(c.subject) || /^BREAKING[ -]CHANGE:/m.test(c.body ?? ""));
  const feature = commits.some((c) => FEAT_SUBJECT.test(c.subject));
  if (major === 0) return breaking ? "minor" : "patch";
  return breaking ? "major" : feature ? "minor" : "patch";
}

/** Commits worth listing in release notes: not merges, not earlier release commits. */
export function noteworthy(commits) {
  return commits.filter((c) => c.subject && !NOISE_SUBJECT.test(c.subject));
}

// ---- Planning --------------------------------------------------------------------------------------------------

/** Files that end up in the published package. Changes elsewhere (tests, docs, CI) do not need a release. */
export function isReleasableFile(path) {
  return /^(src\/|README\.md$|LICENSE$|package\.json$|tsconfig\.json$)/.test(path);
}

/**
 * Decide what the workflow should do for a push to main.
 *
 *  - Never published: publish the version in package.json.
 *  - package.json is ahead of npm (someone bumped it by hand): publish that version, as written.
 *  - Otherwise, if the published package would change since the last release: bump automatically.
 *  - Otherwise: nothing to publish.
 */
export function planRelease({ name, pkgVersion, npmVersion, commits, changedFiles, lastTag }) {
  if (!npmVersion) {
    return { name, publish: true, mode: "manual", version: pkgVersion, level: null, reason: `${name} has not been published yet, so ${pkgVersion} goes out as written.` };
  }
  if (compareVersions(pkgVersion, npmVersion) > 0) {
    return { name, publish: true, mode: "manual", version: pkgVersion, level: null, reason: `package.json is ahead of npm (${npmVersion}), so ${pkgVersion} goes out as written.` };
  }
  const since = lastTag ?? "the beginning";
  if (!changedFiles.some(isReleasableFile)) {
    return { name, publish: false, mode: "none", version: npmVersion, level: null, reason: `No changes to the published package since ${since}, so there is nothing to release.` };
  }
  const level = bumpLevel(commits, npmVersion);
  const version = bumpVersion(npmVersion, level);
  return { name, publish: true, mode: "auto", version, level, reason: `The published package changed since ${since}: ${level} bump from ${npmVersion}.` };
}

// ---- Release notes ---------------------------------------------------------------------------------------------

export function changelogEntry({ version, date, commits, sha, lastTag, level }) {
  const items = noteworthy(commits).map((c) => `- ${c.subject}`);
  const count = items.length;
  const summary = `Automatic ${level ?? "patch"} release${lastTag ? ` since ${lastTag}` : ""}: ${count} change${count === 1 ? "" : "s"}.`;
  return [
    `## ${version} — ${date}`,
    "",
    "### Summary",
    "",
    summary,
    "",
    "### Changes",
    "",
    ...(items.length ? items : ["- Changes to the published package."]),
    "",
    "### Verification",
    "",
    `- Published by the release workflow from ${sha.slice(0, 7)} after CI passed: typecheck, tests, audit, and the package check.`,
    "",
    "",
  ].join("\n");
}

/** Insert an entry under the "# Releases" title. */
export function prependEntry(markdown, entry) {
  if (markdown.startsWith("# Releases\n")) return markdown.replace(/^# Releases\n+/, `# Releases\n\n${entry}`);
  return `# Releases\n\n${entry}${markdown}`;
}

/** The body of the "## <version> — date" section, without its heading, or null. */
export function extractSection(markdown, version) {
  const lines = markdown.split("\n");
  const start = lines.findIndex((l) => l.startsWith("## ") && l.slice(3).trim().split(/\s+/)[0] === version);
  if (start === -1) return null;
  let end = lines.findIndex((l, i) => i > start && l.startsWith("## "));
  if (end === -1) end = lines.length;
  return lines.slice(start + 1, end).join("\n").trim();
}

// ---- Gathering input -------------------------------------------------------------------------------------------

function run(file, args, opts = {}) {
  return execFileSync(file, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"], ...opts }).trim();
}

function lastReleaseTag() {
  try {
    return run("git", ["describe", "--tags", "--abbrev=0", "--match", "v*"]);
  } catch {
    return null;
  }
}

function gitCommits(lastTag) {
  const range = lastTag ? [`${lastTag}..HEAD`] : [];
  const out = run("git", ["log", "--format=%H%x1f%s%x1f%b%x1e", ...range]);
  return out
    .split("\x1e")
    .map((r) => r.trim())
    .filter(Boolean)
    .map((r) => {
      const [sha, subject, body] = r.split("\x1f");
      return { sha, subject: subject ?? "", body: body ?? "" };
    })
    .reverse();
}

function gitChangedFiles(lastTag) {
  const out = lastTag ? run("git", ["diff", "--name-only", lastTag, "HEAD"]) : run("git", ["ls-files"]);
  return out.split("\n").filter(Boolean);
}

/** Latest version on npm, or null if the package has never been published. A network error throws: never guess. */
function npmLatest(name) {
  try {
    return run("npm", ["view", name, "version"]);
  } catch (err) {
    const text = `${err.stderr ?? ""}${err.stdout ?? ""}`;
    if (/E404|404 Not Found/.test(text)) return null;
    throw new Error(`Could not read the latest version of ${name} from npm: ${text.trim().split("\n")[0] || err.message}`);
  }
}

function readPackage() {
  return JSON.parse(readFileSync("package.json", "utf8"));
}

function arg(argv, flag) {
  const i = argv.indexOf(flag);
  return i === -1 ? undefined : argv[i + 1];
}

function planFromRepo(argv) {
  const pkg = readPackage();
  const npmVersion = arg(argv, "--npm-version") ?? npmLatest(pkg.name);
  const lastTag = lastReleaseTag();
  const commits = gitCommits(lastTag);
  const changedFiles = gitChangedFiles(lastTag);
  const plan = planRelease({ name: pkg.name, pkgVersion: pkg.version, npmVersion, commits, changedFiles, lastTag });
  return { ...plan, npmVersion: npmVersion ?? null, lastTag, sha: run("git", ["rev-parse", "HEAD"]), commits: noteworthy(commits).map((c) => c.subject) };
}

function summaryMarkdown(plan) {
  const head = plan.publish
    ? `### Release plan: ${plan.name}@${plan.version}`
    : "### Release plan: nothing to release";
  const lines = [head, "", plan.reason, ""];
  if (plan.publish && plan.mode === "auto") lines.push(`Mode: automatic ${plan.level} bump. The workflow commits \`${plan.version}\` to main, publishes it, and tags \`v${plan.version}\`.`, "");
  if (plan.publish && plan.mode === "manual") lines.push("Mode: version taken from package.json.", "");
  if (plan.commits.length) lines.push("Changes since the last release:", "", ...plan.commits.map((c) => `- ${c}`), "");
  return lines.join("\n");
}

// ---- Commands --------------------------------------------------------------------------------------------------

function cmdPlan(argv) {
  const plan = planFromRepo(argv);
  const out = arg(argv, "--out");
  if (out) writeFileSync(out, JSON.stringify(plan, null, 2) + "\n");
  const ghOut = arg(argv, "--github-output");
  if (ghOut) {
    const one = (v) => String(v ?? "").replace(/[\r\n]+/g, " ");
    appendFileSync(ghOut, ["publish", "mode", "version", "name", "reason"].map((k) => `${k}=${one(plan[k])}`).join("\n") + "\n");
  }
  const summary = arg(argv, "--summary");
  if (summary) appendFileSync(summary, summaryMarkdown(plan) + "\n");
  console.log(JSON.stringify(plan, null, 2));
}

function cmdApply(argv) {
  const planFile = arg(argv, "--plan");
  if (!planFile) throw new Error("apply needs --plan <file>");
  const plan = JSON.parse(readFileSync(planFile, "utf8"));
  if (!plan.publish || plan.mode !== "auto") {
    console.log("Nothing to apply: the version is taken from package.json as written.");
    return;
  }
  parseVersion(plan.version); // refuse anything that is not x.y.z before it reaches a command line
  // Updates package.json and package-lock.json; creates no commit and no tag.
  run("npm", ["version", plan.version, "--no-git-tag-version"]);
  const entry = changelogEntry({
    version: plan.version,
    date: new Date().toISOString().slice(0, 10),
    commits: plan.commits.map((subject) => ({ subject, body: "" })),
    sha: plan.sha,
    lastTag: plan.lastTag,
    level: plan.level,
  });
  const file = "RELEASE.md";
  writeFileSync(file, prependEntry(existsSync(file) ? readFileSync(file, "utf8") : "", entry));
  console.log(`Applied ${plan.name}@${plan.version}`);
}

function cmdNotes(argv) {
  const version = arg(argv, "--version");
  if (!version) throw new Error("notes needs --version <x.y.z>");
  parseVersion(version);
  const section = existsSync("RELEASE.md") ? extractSection(readFileSync("RELEASE.md", "utf8"), version) : null;
  console.log(section || `See RELEASE.md for the changes in ${version}.`);
}

export function main(argv) {
  const [command, ...rest] = argv;
  if (command === "plan") return cmdPlan(rest);
  if (command === "apply") return cmdApply(rest);
  if (command === "notes") return cmdNotes(rest);
  throw new Error("usage: release.mjs plan | apply --plan <file> | notes --version <x.y.z>");
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  try {
    main(process.argv.slice(2));
  } catch (err) {
    console.error(`release.mjs: ${err.message}`);
    process.exit(1);
  }
}
