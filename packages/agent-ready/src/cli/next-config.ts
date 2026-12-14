/**
 * Source-level transform that wraps a next.config default export with withAgent().
 * Deliberately dependency-free: a small JS/TS-aware scanner (strings, template literals,
 * comments, regex literals, bracket depth) finds the end of the exported expression.
 */

export type ModuleFormat = "esm" | "cjs";

export type WrapResult =
  | { status: "wrapped"; code: string; format: ModuleFormat }
  | { status: "already" }
  | { status: "unsupported"; reason: string };

export const NEXT_CONFIG_FILES = [
  "next.config.js",
  "next.config.mjs",
  "next.config.ts",
  "next.config.mts",
  "next.config.cjs",
] as const;

const IMPORT_ESM = `import { withAgent } from "@aayan91/agent-ready/next";`;
const IMPORT_CJS = `const { withAgent } = require("@aayan91/agent-ready/next");`;

/** Code for the withAgent options object literal (multi-line, 2-space indented, no trailing newline). */
export interface GeneratedFiles {
  /** false: write `robots: false` (no generated robots.txt). */
  robots?: boolean;
  /** false: write `sitemap: false` (no generated sitemap.xml or sitemap.md). */
  sitemap?: boolean;
}

export function optionsObjectCode(siteUrl: string | undefined, gen: GeneratedFiles = {}): string {
  const url = siteUrl
    ? [`  siteUrl: ${JSON.stringify(siteUrl)},`]
    : [
        "  // TODO: set NEXT_PUBLIC_SITE_URL to your public site URL (e.g. https://example.com).",
        `  siteUrl: process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000",`,
      ];
  return [
    "{",
    ...url,
    "  // How AI may use your content (https://contentsignals.org). Add aiTrain: true or false to say",
    "  // whether models may train on it.",
    "  contentSignals: { search: true, aiInput: true },",
    ...generatedLines(gen),
    "}",
  ].join("\n");
}

function generatedLines(gen: GeneratedFiles): string[] {
  const off: string[] = [];
  if (gen.robots === false) off.push("  robots: false, // no generated robots.txt");
  if (gen.sitemap === false) off.push("  sitemap: false, // no generated sitemap.xml or sitemap.md");
  if (gen.robots !== false || gen.sitemap !== false) {
    const on = [gen.robots !== false ? "robots.txt (AI crawler rules)" : "", gen.sitemap !== false ? "sitemap.xml (if you have none) and sitemap.md" : ""].filter(Boolean).join(", ");
    const flags = [gen.robots !== false ? "robots: false" : "", gen.sitemap !== false ? "sitemap: false" : ""].filter(Boolean).join(" or ");
    off.unshift(`  // Also generated: ${on}. Turn off with ${flags}.`);
  }
  return off;
}

/** A brand new next.config when the project has none. */
export function newNextConfig(kind: "ts" | "mjs", siteUrl: string | undefined, gen: GeneratedFiles = {}): string {
  const opts = optionsObjectCode(siteUrl, gen);
  if (kind === "ts") {
    return [
      `import type { NextConfig } from "next";`,
      IMPORT_ESM,
      "",
      "const nextConfig: NextConfig = {};",
      "",
      `export default withAgent(nextConfig, ${opts});`,
      "",
    ].join("\n");
  }
  return [
    IMPORT_ESM,
    "",
    "/** @type {import('next').NextConfig} */",
    "const nextConfig = {};",
    "",
    `export default withAgent(nextConfig, ${opts});`,
    "",
  ].join("\n");
}

/** Replace comments and string/template/regex contents with spaces, keeping offsets and newlines. */
export function maskCode(src: string): string {
  const out = src.split("");
  const blank = (from: number, to: number) => {
    for (let k = from; k < to && k < out.length; k++) if (out[k] !== "\n") out[k] = " ";
  };
  let i = 0;
  let lastSignificant = "";
  while (i < src.length) {
    const ch = src[i]!;
    const next = src[i + 1];
    if (ch === "/" && next === "/") {
      const end = src.indexOf("\n", i);
      const stop = end === -1 ? src.length : end;
      blank(i, stop);
      i = stop;
      continue;
    }
    if (ch === "/" && next === "*") {
      const end = src.indexOf("*/", i + 2);
      const stop = end === -1 ? src.length : end + 2;
      blank(i, stop);
      i = stop;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      let k = i + 1;
      while (k < src.length && src[k] !== ch) {
        if (src[k] === "\\") k++;
        else if (ch !== "`" && src[k] === "\n") break;
        k++;
      }
      blank(i + 1, k);
      i = k + 1;
      lastSignificant = ch;
      continue;
    }
    if (ch === "/" && (lastSignificant === "" || "(,=:[!&|?{};+-*%<>~^".includes(lastSignificant))) {
      // Regex literal.
      let k = i + 1;
      let inClass = false;
      while (k < src.length && src[k] !== "\n") {
        const c = src[k]!;
        if (c === "\\") k++;
        else if (c === "[") inClass = true;
        else if (c === "]") inClass = false;
        else if (c === "/" && !inClass) break;
        k++;
      }
      blank(i + 1, k);
      i = k + 1;
      lastSignificant = "/";
      continue;
    }
    if (!/\s/.test(ch)) lastSignificant = ch;
    i++;
  }
  return out.join("");
}

const CONTINUATION_END = /(?:[=+\-*/%,.?:&|<>!(\[{]|\b(?:satisfies|as|in|instanceof|typeof|new|await))$/;
const CONTINUATION_START = /^(?:[.?)\]}+\-*/%&|=,<>]|satisfies\b|as\b|in\b|instanceof\b)/;

/** Index (exclusive) where the expression starting at `start` ends, on masked source. */
export function findExpressionEnd(masked: string, start: number): number {
  let depth = 0;
  let i = start;
  for (; i < masked.length; i++) {
    const ch = masked[i]!;
    if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") {
      if (depth === 0) return trimEnd(masked, start, i);
      depth--;
    } else if (ch === ";" && depth === 0) return trimEnd(masked, start, i);
    else if (ch === "\n" && depth === 0) {
      const before = masked.slice(start, i).trimEnd();
      const after = masked.slice(i).trimStart();
      if (before.length > 0 && !CONTINUATION_END.test(before) && !CONTINUATION_START.test(after)) {
        return trimEnd(masked, start, i);
      }
    }
  }
  return trimEnd(masked, start, i);
}

function trimEnd(masked: string, start: number, end: number): number {
  let e = end;
  while (e > start && /\s/.test(masked[e - 1]!)) e--;
  return e;
}

function isFunctionExpression(expr: string): boolean {
  return /^(?:async\b|function\b|class\b|\([^)]*\)\s*(?::[^=]+)?=>|[A-Za-z_$][\w$]*\s*=>)/.test(expr.trim());
}

/** Whether `name` is declared as a function in the masked source. */
function isFunctionBinding(masked: string, src: string, name: string): boolean {
  const esc = name.replace(/[$]/g, "\\$");
  const fnDecl = new RegExp(`\\b(?:async\\s+)?function\\s*\\*?\\s*${esc}\\s*\\(`);
  if (fnDecl.test(masked)) return true;
  const varDecl = new RegExp(`\\b(?:const|let|var)\\s+${esc}\\b[^=]*=\\s*`, "g");
  let m: RegExpExecArray | null;
  while ((m = varDecl.exec(masked))) {
    const valueStart = m.index + m[0].length;
    const end = findExpressionEnd(masked, valueStart);
    if (isFunctionExpression(src.slice(valueStart, end))) return true;
  }
  return false;
}

function insertImport(src: string, masked: string, format: ModuleFormat): string {
  if (format === "esm") {
    // After the last top-level import statement, or at the very top.
    const importRe = /^import\b[^;]*?["'][^"'\n]*["'][ \t]*;?[ \t]*$/gm;
    // Imports' module specifiers are masked, so match on masked text but require a quote pair: use original.
    let lastEnd = -1;
    let m: RegExpExecArray | null;
    while ((m = importRe.exec(src))) {
      // Make sure the match starts in real code (not inside a comment/string).
      if (masked.slice(m.index, m.index + 6) === "import") lastEnd = m.index + m[0].length;
    }
    if (lastEnd >= 0) return `${src.slice(0, lastEnd)}\n${IMPORT_ESM}${src.slice(lastEnd)}`;
    const at = headerEnd(src);
    return `${src.slice(0, at)}${IMPORT_ESM}\n\n${src.slice(at)}`;
  }
  const at = headerEnd(src);
  return `${src.slice(0, at)}${IMPORT_CJS}\n\n${src.slice(at)}`;
}

/** Skip a shebang, `// @ts-...` directive comments and "use strict" at the top of the file. */
function headerEnd(src: string): number {
  let at = 0;
  const re = /^(?:#![^\n]*|\/\/\s*@ts-[^\n]*|["']use strict["'];?[ \t]*)(?:\r?\n|$)/;
  for (;;) {
    const rest = src.slice(at);
    const m = re.exec(rest);
    if (!m || m[0] === "") break;
    at += m[0].length;
  }
  return at;
}

/** Wrap the default export of a next.config source with withAgent(). */
export function wrapNextConfig(src: string, opts: { siteUrl?: string; fileName?: string } & GeneratedFiles): WrapResult {
  const masked = maskCode(src);
  if (/\bwithAgent\s*\(/.test(masked)) return { status: "already" };

  const esm = /^[ \t]*export\s+default\s+/m.exec(masked);
  const cjs = /\bmodule\.exports\s*=\s*/.exec(masked);
  const match = esm ?? cjs;
  if (!match) {
    if (/\bexport\s*\{[^}]*\bas\s+default\b/.test(masked)) {
      return { status: "unsupported", reason: "`export { x as default }` is not supported" };
    }
    return { status: "unsupported", reason: "no `export default` or `module.exports =` found" };
  }
  let format: ModuleFormat = esm ? "esm" : "cjs";
  if (opts.fileName?.endsWith(".cjs")) format = "cjs";

  const exprStart = match.index + match[0].length;
  const exprEnd = findExpressionEnd(masked, exprStart);
  const expr = src.slice(exprStart, exprEnd);
  if (expr.trim() === "") return { status: "unsupported", reason: "empty default export" };

  if (isFunctionExpression(expr)) {
    return { status: "unsupported", reason: "the config exports a function (phase-based config)" };
  }
  const ident = /^[A-Za-z_$][\w$]*$/.exec(expr.trim());
  if (ident && isFunctionBinding(masked, src, ident[0])) {
    return { status: "unsupported", reason: `\`${ident[0]}\` is a function (phase-based config)` };
  }

  const wrapped = `withAgent(${expr}, ${optionsObjectCode(opts.siteUrl, opts)})`;
  const replaced = src.slice(0, exprStart) + wrapped + src.slice(exprEnd);
  const code = insertImport(replaced, maskCode(replaced), format);
  return { status: "wrapped", code, format };
}

/** Manual instructions shown when automatic wrapping is not possible. */
export function manualWrapInstructions(fileName: string, siteUrl: string | undefined, gen: GeneratedFiles = {}): string {
  const cjs = fileName.endsWith(".cjs");
  const imp = cjs ? IMPORT_CJS : IMPORT_ESM;
  return [
    `Wrap your config in ${fileName} manually:`,
    "",
    `  ${imp}`,
    "",
    `  // wrap the object your config resolves to:`,
    `  withAgent(nextConfig, ${optionsObjectCode(siteUrl, gen).replace(/\n/g, "\n  ")})`,
  ].join("\n");
}
