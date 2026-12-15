import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
// @ts-expect-error plain ESM script without type declarations
import * as release from "../scripts/release.mjs";

const { bumpLevel, bumpVersion, changelogEntry, compareVersions, extractSection, isReleasableFile, noteworthy, parseVersion, planRelease, prependEntry } = release;
const NAME = "@scope/pkg";
const c = (subject: string, body = "") => ({ subject, body });

describe("versions", () => {
  it("parses, compares numerically, and bumps", () => {
    expect(parseVersion("v1.2.3")).toEqual([1, 2, 3]);
    expect(() => parseVersion("1.2")).toThrow(/x\.y\.z/);
    expect(() => parseVersion("1.2.3; rm -rf /")).toThrow();
    expect(compareVersions("0.1.10", "0.1.9")).toBe(1);
    expect(compareVersions("0.2.0", "0.10.0")).toBe(-1);
    expect(compareVersions("1.0.0", "1.0.0")).toBe(0);
    expect(bumpVersion("0.1.5", "patch")).toBe("0.1.6");
    expect(bumpVersion("0.1.5", "minor")).toBe("0.2.0");
    expect(bumpVersion("0.1.5", "major")).toBe("1.0.0");
    expect(bumpVersion("1.9.9", "minor")).toBe("1.10.0");
  });
});

describe("bumpLevel", () => {
  it("before 1.0: features and fixes are patches, a breaking change is a minor", () => {
    expect(bumpLevel([c("feat(cli): add update")], "0.1.5")).toBe("patch");
    expect(bumpLevel([c("fix: tree default")], "0.1.5")).toBe("patch");
    expect(bumpLevel([c("feat!: drop the review gate")], "0.1.5")).toBe("minor");
    expect(bumpLevel([c("refactor(api)!: rename tools")], "0.1.5")).toBe("minor");
    expect(bumpLevel([c("feat: x", "BREAKING CHANGE: removes prd_foo")], "0.1.5")).toBe("minor");
  });

  it("from 1.0: breaking is major, a feature is minor, anything else is patch", () => {
    expect(bumpLevel([c("fix: a"), c("docs: b")], "1.2.3")).toBe("patch");
    expect(bumpLevel([c("fix: a"), c("feat(ui): b")], "1.2.3")).toBe("minor");
    expect(bumpLevel([c("feat: a"), c("fix!: b")], "1.2.3")).toBe("major");
  });

  it("does not mistake words that merely start with feat", () => {
    expect(bumpLevel([c("features: list them")], "1.0.0")).toBe("patch");
  });
});

describe("isReleasableFile", () => {
  it("only files that end up in the package count", () => {
    for (const f of ["src/cli.ts", "src/ui/page.ts", "README.md", "package.json", "tsconfig.json", "LICENSE"]) expect(isReleasableFile(f)).toBe(true);
    for (const f of ["test/x.test.ts", "docs/README.md", "RELEASE.md", "DECISIONS.md", ".github/workflows/release.yml", "scripts/release.mjs", "package-lock.json", "CLAUDE.md"]) expect(isReleasableFile(f)).toBe(false);
  });
});

describe("planRelease", () => {
  const base = { name: NAME, pkgVersion: "0.1.5", npmVersion: "0.1.5", lastTag: "v0.1.5", commits: [c("feat: a")], changedFiles: ["src/a.ts"] };

  it("publishes the version as written when the package was never published", () => {
    expect(planRelease({ ...base, npmVersion: null, pkgVersion: "0.1.0" })).toMatchObject({ publish: true, mode: "manual", version: "0.1.0" });
  });

  it("honors a manual bump: package.json ahead of npm goes out as written", () => {
    const p = planRelease({ ...base, pkgVersion: "0.2.0", changedFiles: ["RELEASE.md"] });
    expect(p).toMatchObject({ publish: true, mode: "manual", version: "0.2.0" });
  });

  it("bumps automatically when the published package changed", () => {
    expect(planRelease(base)).toMatchObject({ publish: true, mode: "auto", level: "patch", version: "0.1.6" });
    expect(planRelease({ ...base, commits: [c("feat!: x")] })).toMatchObject({ mode: "auto", level: "minor", version: "0.2.0" });
  });

  it("builds on npm's latest when package.json is behind it (a lost version commit)", () => {
    expect(planRelease({ ...base, pkgVersion: "0.1.3", npmVersion: "0.1.5" })).toMatchObject({ mode: "auto", version: "0.1.6" });
  });

  it("does nothing when only tests, docs, or CI changed", () => {
    const p = planRelease({ ...base, changedFiles: ["test/a.test.ts", "docs/NOTES.md", ".github/workflows/release.yml", "RELEASE.md"] });
    expect(p).toMatchObject({ publish: false, mode: "none", version: "0.1.5" });
    expect(p.reason).toContain("v0.1.5");
  });
});

describe("release notes", () => {
  it("lists real changes only, and renders a RELEASE.md entry", () => {
    const commits = [c("feat(cli): add update"), c("merge: add update"), c("Merge branch 'x'"), c("chore(release): pkg 0.1.5 [skip ci]"), c("fix: tree")];
    expect(noteworthy(commits).map((x: { subject: string }) => x.subject)).toEqual(["feat(cli): add update", "fix: tree"]);
    const entry = changelogEntry({ version: "0.1.6", date: "2026-12-16", commits, sha: "0123456789abcdef", lastTag: "v0.1.5", level: "patch" });
    expect(entry).toContain("## 0.1.6 — 2026-12-16");
    expect(entry).toContain("Automatic patch release since v0.1.5: 2 changes.");
    expect(entry).toContain("- feat(cli): add update");
    expect(entry).not.toContain("merge:");
    expect(entry).toContain("from 0123456 after CI passed");
  });

  it("prepends under the title and extracts one version's section", () => {
    const doc = "# Releases\n\n## 0.1.5 — 2026-12-16\n\n### Summary\n\nFive.\n\n## 0.1.4 — 2026-12-11\n\nFour.\n";
    const next = prependEntry(doc, "## 0.1.6 — 2026-12-17\n\nSix.\n\n");
    expect(next.indexOf("0.1.6")).toBeLessThan(next.indexOf("0.1.5"));
    expect(next.startsWith("# Releases\n\n## 0.1.6")).toBe(true);
    expect(extractSection(next, "0.1.5")).toBe("### Summary\n\nFive.");
    expect(extractSection(next, "0.1.4")).toBe("Four.");
    expect(extractSection(next, "0.1.3")).toBeNull();
    expect(extractSection(next, "0.1")).toBeNull();
    expect(prependEntry("", "## 1.0.0 — d\n\n")).toBe("# Releases\n\n## 1.0.0 — d\n\n");
  });
});

// ---- The real script against a throwaway repository ---------------------------------------------------------------

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) if (d.startsWith(os.tmpdir())) rmSync(d, { recursive: true, force: true });
});

const SCRIPT = path.resolve(import.meta.dirname, "../scripts/release.mjs");
function git(cwd: string, ...args: string[]) {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" }).trim();
}
function repo() {
  const dir = mkdtempSync(path.join(os.tmpdir(), "dn-release-"));
  dirs.push(dir);
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: NAME, version: "0.1.5" }, null, 2));
  writeFileSync(path.join(dir, "RELEASE.md"), "# Releases\n\n## 0.1.5 — 2026-12-16\n\n### Summary\n\nFive.\n");
  mkdirSync(path.join(dir, "src"));
  writeFileSync(path.join(dir, "src", "a.ts"), "export {};\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "chore(release): pkg 0.1.5");
  git(dir, "tag", "-a", "v0.1.5", "-m", "0.1.5");
  return dir;
}
function commit(dir: string, file: string, subject: string) {
  mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  writeFileSync(path.join(dir, file), `${Math.random()}\n`);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", subject);
}
const cli = (dir: string, ...args: string[]) => execFileSync("node", [SCRIPT, ...args], { cwd: dir, encoding: "utf8" });

describe("release.mjs against a git repository", () => {
  it("plans nothing for a CI-only change and writes GitHub outputs", () => {
    const dir = repo();
    commit(dir, ".github/workflows/x.yml", "ci: tweak");
    const out = path.join(dir, "gh-output.txt");
    const sum = path.join(dir, "summary.md");
    cli(dir, "plan", "--npm-version", "0.1.5", "--out", path.join(dir, "plan.json"), "--github-output", out, "--summary", sum);
    const lines = readFileSync(out, "utf8").trim().split("\n");
    expect(lines).toContain("publish=false");
    expect(lines).toContain(`name=${NAME}`);
    expect(readFileSync(sum, "utf8")).toContain("nothing to release");
  });

  it("plans, applies, and re-reads an automatic release", () => {
    const dir = repo();
    commit(dir, "src/b.ts", "feat(cli): add b");
    commit(dir, "test/b.test.ts", "test: cover b");
    commit(dir, "docs/x.md", "merge: add b");
    const planFile = path.join(dir, "plan.json");
    const out = path.join(dir, "gh-output.txt");
    cli(dir, "plan", "--npm-version", "0.1.5", "--out", planFile, "--github-output", out);
    const plan = JSON.parse(readFileSync(planFile, "utf8"));
    expect(plan).toMatchObject({ publish: true, mode: "auto", level: "patch", version: "0.1.6", lastTag: "v0.1.5" });
    expect(plan.commits).toEqual(["feat(cli): add b", "test: cover b"]);
    expect(readFileSync(out, "utf8")).toContain("version=0.1.6");

    cli(dir, "apply", "--plan", planFile);
    expect(JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8")).version).toBe("0.1.6");
    const notes = readFileSync(path.join(dir, "RELEASE.md"), "utf8");
    expect(notes.startsWith("# Releases\n\n## 0.1.6")).toBe(true);
    expect(notes).toContain("- feat(cli): add b");
    expect(notes).toContain("## 0.1.5");

    // The tag job reads the same text back for the GitHub Release body.
    const body = cli(dir, "notes", "--version", "0.1.6");
    expect(body).toContain("### Changes");
    expect(body).not.toContain("## 0.1.6");
  });

  it("takes a hand-bumped version as written, and apply changes nothing", () => {
    const dir = repo();
    writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: NAME, version: "0.3.0" }, null, 2));
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "chore(release): pkg 0.3.0");
    const planFile = path.join(dir, "plan.json");
    cli(dir, "plan", "--npm-version", "0.1.5", "--out", planFile);
    expect(JSON.parse(readFileSync(planFile, "utf8"))).toMatchObject({ publish: true, mode: "manual", version: "0.3.0" });
    const before = readFileSync(path.join(dir, "RELEASE.md"), "utf8");
    cli(dir, "apply", "--plan", planFile);
    expect(readFileSync(path.join(dir, "RELEASE.md"), "utf8")).toBe(before);
    expect(JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8")).version).toBe("0.3.0");
  });

  it("refuses a plan whose version is not x.y.z, and bad arguments", () => {
    const dir = repo();
    writeFileSync(path.join(dir, "bad.json"), JSON.stringify({ publish: true, mode: "auto", version: "1.0.0; touch pwned", commits: [] }));
    expect(() => cli(dir, "apply", "--plan", path.join(dir, "bad.json"))).toThrow();
    expect(() => cli(dir, "notes", "--version", "not-a-version")).toThrow();
    expect(() => cli(dir, "bogus")).toThrow();
  });
});

// ---- Guard rails on the workflow file --------------------------------------------------------------------------------

describe("release.yml permissions", () => {
  const yml = readFileSync(path.resolve(import.meta.dirname, "../.github/workflows/release.yml"), "utf8");
  const jobsAt = yml.indexOf("\njobs:\n");
  const jobs: Record<string, string> = {};
  const headers = [...yml.slice(jobsAt).matchAll(/^  ([a-z]+):\s*$/gm)];
  headers.forEach((h, i) => {
    const start = jobsAt + h.index!;
    const end = i + 1 < headers.length ? jobsAt + headers[i + 1]!.index! : yml.length;
    jobs[h[1]!] = yml.slice(start, end);
  });

  it("has the four jobs, in the file npm's trusted publisher is bound to", () => {
    expect(Object.keys(jobs)).toEqual(["verify", "plan", "publish", "tag"]);
  });

  it("only the publish job can mint an npm token, and it cannot write to the repo", () => {
    expect(yml.match(/id-token: write/g)).toHaveLength(1);
    expect(jobs.publish).toContain("id-token: write");
    expect(jobs.publish).not.toContain("contents: write");
    expect(yml.match(/^\s+run: npm publish\s*$/gm)).toHaveLength(1);
    expect(jobs.publish).toContain("persist-credentials: false");
    expect(jobs.publish).toContain("npm ci --ignore-scripts");
  });

  it("only the plan and tag jobs can write to the repo", () => {
    expect(yml.match(/contents: write/g)).toHaveLength(2);
    expect(jobs.plan).toContain("contents: write");
    expect(jobs.tag).toContain("contents: write");
    expect(jobs.verify).not.toContain("write");
  });

  it("releases one at a time and never cancels a publish", () => {
    expect(yml).toContain("group: release-npm");
    expect(yml).toContain("cancel-in-progress: false");
  });

  it("runs only for pushes to main, and publishes only after CI and a plan", () => {
    expect(yml).toMatch(/on:\n  push:\n    branches:\n      - main\n/);
    expect(jobs.plan).toContain("needs: verify");
    expect(jobs.publish).toContain("needs: plan");
    expect(jobs.publish).toContain("needs.plan.outputs.publish == 'true'");
    expect(jobs.tag).toContain("needs.publish.outputs.published == 'true'");
  });

  it("names the publish and tag jobs after the version", () => {
    expect(jobs.publish).toContain("name: Publish ${{ needs.plan.outputs.name }}@${{ needs.plan.outputs.version }}");
    expect(jobs.tag).toContain("name: Tag v${{ needs.plan.outputs.version }}");
  });
});
