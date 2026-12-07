import { createRequire } from "node:module";

/** This package's package.json. `../package.json` is the package root from both src/ (tests) and dist/ (installed). */
export const PACKAGE = createRequire(import.meta.url)("../package.json") as { name: string; version: string };
