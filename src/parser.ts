import path from "node:path";
import { Lexer, type Token, type Tokens } from "marked";
import type { DocMetadata, LoadedDoc, ParsedDoc, ParsedSection, Platform } from "./types.js";

const NUMERIC_PREFIX = /^\d+(?:\.\d+)*[-_ ]*/;

/** Strip numeric ordering prefix and turn separators into spaces: "02.01-sign-in" -> "sign in". */
export function cleanName(name: string): string {
  return name
    .replace(/\.md$/i, "")
    .replace(NUMERIC_PREFIX, "")
    .replace(/[-_]+/g, " ")
    .trim();
}

export function inferMetadata(docPath: string, title: string): DocMetadata {
  const parts = docPath.split("/");
  const file = parts[parts.length - 1]!;
  const dirs = parts.slice(0, -1);

  let platform: Platform = "shared";
  let platformIdx = -1;
  dirs.forEach((d, i) => {
    const c = cleanName(d).toLowerCase().replace(/\s+/g, "-");
    if (platformIdx === -1 && (c === "web-app" || c === "mobile-app")) {
      platform = c;
      platformIdx = i;
    }
  });

  let featureDir: string | undefined;
  if (platformIdx >= 0) featureDir = dirs[platformIdx + 1];
  else featureDir = dirs[dirs.length - 1];
  const featureArea = featureDir ? cleanName(featureDir).toLowerCase().replace(/\s+/g, "-") || null : null;

  const stem = file.match(/^(\d+)(?:\.\d+)*[-_ ]/);
  return {
    platform,
    featureArea,
    flowGroup: stem ? `${dirs.join("/")}/${stem[1]}` : null,
    displayTitle: title || cleanName(file),
  };
}

function walkTokens(tokens: Token[] | undefined, visit: (t: Token) => void): void {
  if (!tokens) return;
  for (const t of tokens) {
    visit(t);
    const anyT = t as Token & { tokens?: Token[]; items?: Token[] };
    if (anyT.tokens) walkTokens(anyT.tokens, visit);
    if (anyT.items) walkTokens(anyT.items, visit);
  }
}

function resolveRelative(fromDoc: string, href: string): string | null {
  if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith("#") || href.startsWith("//")) return null;
  const clean = href.split("#")[0]!.split("?")[0]!;
  if (!clean) return null;
  let decoded = clean;
  try {
    decoded = decodeURI(clean);
  } catch {
    /* keep raw */
  }
  const joined = decoded.startsWith("/")
    ? path.posix.normalize(decoded.slice(1))
    : path.posix.normalize(path.posix.join(path.posix.dirname(fromDoc), decoded));
  return joined.startsWith("..") ? null : joined;
}

function tableToText(t: Tokens.Table): string {
  const header = t.header.map((c) => c.text).join(" | ");
  const rows = t.rows.map((r) => r.map((c) => c.text).join(" | "));
  return [header, ...rows].join("\n");
}

export function parseDoc(doc: LoadedDoc, knownPaths: Set<string>): ParsedDoc {
  const tokens = new Lexer().lex(doc.content);
  const sections: ParsedSection[] = [];
  const links = new Set<string>();
  const broken = new Set<string>();
  const images = new Set<string>();
  const tableHints: string[] = [];

  walkTokens(tokens, (t) => {
    if (t.type === "heading") {
      const h = t as Tokens.Heading;
      sections.push({ heading: h.text, depth: h.depth });
    } else if (t.type === "link") {
      const target = resolveRelative(doc.path, (t as Tokens.Link).href);
      if (target && target.toLowerCase().endsWith(".md") && target !== doc.path) {
        (knownPaths.has(target) ? links : broken).add(target);
      }
    } else if (t.type === "image") {
      const target = resolveRelative(doc.path, (t as Tokens.Image).href);
      if (target) images.add(target);
    } else if (t.type === "table") {
      tableHints.push(tableToText(t as Tokens.Table));
    }
  });

  const firstH1 = sections.find((s) => s.depth === 1) ?? sections[0];
  return {
    path: doc.path,
    title: firstH1?.heading.trim() || cleanName(doc.path.split("/").pop()!),
    sections,
    links: [...links].sort(),
    brokenLinks: [...broken].sort(),
    images: [...images].sort(),
    tableHints,
  };
}
