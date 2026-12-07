// Packs the npm tarball the way `npm publish` would and checks what it ships.
import { execFile } from "node:child_process";
import { lstat, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const root = fileURLToPath(new URL("..", import.meta.url));
const packageJson = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
const temporaryDirectory = await mkdtemp(join(tmpdir(), "docnexus-package-"));

const REQUIRED = ["package.json", "README.md", "LICENSE", "dist/cli.js", "dist/mcp.js", "dist/pkg.js"];
const EXCLUDED = [
  "src",
  "test",
  "scripts",
  "AGENTS.md",
  "CLAUDE.md",
  "DECISIONS.md",
  "RELEASE.md",
  "build-specs.md",
  "DocNexus.code-workspace",
  "tsconfig.json",
  "vitest.config.ts",
];

function fail(message) {
  throw new Error(`Package validation failed: ${message}`);
}

async function isFile(path) {
  try {
    return (await lstat(path)).isFile();
  } catch {
    return false;
  }
}

async function exists(path) {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}

try {
  const { stdout } = await execFileAsync(
    "npm",
    ["pack", "--json", "--foreground-scripts=false", "--pack-destination", temporaryDirectory],
    { cwd: root },
  );
  const packages = JSON.parse(stdout);
  const packed = packages[0];
  if (packages.length !== 1 || !packed?.filename) {
    fail("npm pack did not return exactly one tarball");
  }
  if (packed.name !== packageJson.name || packed.version !== packageJson.version) {
    fail(`tarball is ${packed.name}@${packed.version}; expected ${packageJson.name}@${packageJson.version}`);
  }

  await execFileAsync("tar", ["-xzf", join(temporaryDirectory, packed.filename), "-C", temporaryDirectory]);
  const packageDirectory = join(temporaryDirectory, "package");

  for (const [name, target] of Object.entries(packageJson.bin ?? {})) {
    if (!(await isFile(join(packageDirectory, target)))) {
      fail(`bin ${name} points at ${target}, which is not in the tarball`);
    }
  }
  for (const path of REQUIRED) {
    if (!(await isFile(join(packageDirectory, path)))) {
      fail(`required file is missing: ${path}`);
    }
  }
  for (const path of EXCLUDED) {
    if (await exists(join(packageDirectory, path))) {
      fail(`development-only path is included: ${path}`);
    }
  }

  // Every shipped .js must come from a current source file; anything else is stale build output.
  const shipped = await readdir(join(packageDirectory, "dist"), { recursive: true });
  for (const file of shipped.filter((f) => f.endsWith(".js"))) {
    const source = join(root, "src", file.replace(/\.js$/u, ".ts"));
    if (!(await isFile(source))) {
      fail(`dist/${file} has no matching src/ file (stale build output)`);
    }
  }

  console.log(`Package validation passed: ${packageJson.name}@${packageJson.version} (${packed.entryCount} files, ${packed.size} bytes)`);
} finally {
  await rm(temporaryDirectory, { force: true, recursive: true });
}
