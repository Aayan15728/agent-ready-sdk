import {
  findJsonLd,
  findMarkdownLinkHeader,
  findMarkdownLinkTag,
  isMarkdownContentType,
  looksLikeHtml,
  looksLikeMarkdown,
  visibleTextFromHtml,
  collapseWhitespace,
} from "./html.js";
import { createColors, stripAnsi, type CliIo, type Colors } from "./io.js";
import { loadPlaywright as defaultLoader, renderedText, type PlaywrightLoader } from "./playwright.js";
import { AI_BOTS, checkAiBots, parseRobotsTxt } from "./robots.js";
import { CHECK_ORDER, computeScore, result, type CheckResult } from "./score.js";
import { readVersion, userAgent as defaultUserAgent } from "./version.js";

export interface CheckOptions {
  /** Per-request timeout in ms. */
  timeout?: number;
  loadPlaywright?: PlaywrightLoader;
  userAgent?: string;
}

export interface CheckReport {
  version: string;
  url: string;
  finalUrl: string;
  score: number;
  earned: number;
  possible: number;
  checks: CheckResult[];
}

/** The main URL could not be fetched (network error or HTTP error). Maps to exit code 2. */
export class MainUrlError extends Error {}

interface Fetched {
  status: number;
  ok: boolean;
  url: string;
  headers: Headers;
  contentType: string | null;
  body: string;
}

const MAX_BODY = 5 * 1024 * 1024;

async function readCapped(res: Response): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.byteLength;
    if (size >= MAX_BODY) {
      await reader.cancel().catch(() => undefined);
      break;
    }
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

async function get(url: string, accept: string, opts: Required<Omit<CheckOptions, "loadPlaywright">>): Promise<Fetched> {
  const res = await fetch(url, {
    headers: { accept, "user-agent": opts.userAgent },
    redirect: "follow",
    signal: AbortSignal.timeout(opts.timeout),
  });
  const body = await readCapped(res);
  return {
    status: res.status,
    ok: res.ok,
    url: res.url || url,
    headers: res.headers,
    contentType: res.headers.get("content-type"),
    body,
  };
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) {
    if (err.name === "TimeoutError" || err.name === "AbortError") return "timed out";
    const cause = (err as { cause?: { code?: string; message?: string } }).cause;
    if (cause?.code) return `${err.message} (${cause.code})`;
    if (cause?.message) return `${err.message} (${cause.message})`;
    return err.message;
  }
  return String(err);
}

/** Normalize CLI input: add https:// when no scheme is given. */
export function normalizeTargetUrl(input: string): URL {
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(input) ? input : `https://${input}`;
  const url = new URL(withScheme);
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("only http(s) URLs are supported");
  return url;
}

/** The `.md` twin of a page URL: `/` → `/index.md`, `/blog/` → `/blog.md`, `/a` → `/a.md`. */
export function markdownSuffixUrl(pageUrl: string): string {
  const u = new URL(pageUrl);
  let path = u.pathname;
  if (!path.endsWith(".md")) {
    if (path === "/" || path === "") path = "/index.md";
    else path = `${path.replace(/\/+$/, "")}.md`;
  }
  u.pathname = path;
  u.hash = "";
  return u.toString();
}

function describeType(ct: string | null): string {
  return (ct ?? "no content-type").split(";")[0]!.trim();
}

async function checkMarkdownAccept(url: string, o: Required<Omit<CheckOptions, "loadPlaywright">>): Promise<CheckResult> {
  const fix = "Serve text/markdown when the Accept header asks for it (agent-ready: withAgent in next.config).";
  try {
    const r = await get(url, "text/markdown", o);
    if (!r.ok) return result("markdown-accept", 0, `HTTP ${r.status} for Accept: text/markdown`, { fix });
    if (isMarkdownContentType(r.contentType) && !looksLikeHtml(r.body)) {
      return result("markdown-accept", 1, "served as text/markdown");
    }
    if (looksLikeMarkdown(r.body)) {
      return result("markdown-accept", 1, `markdown body served as ${describeType(r.contentType)}`);
    }
    return result("markdown-accept", 0, `got ${describeType(r.contentType)}, not markdown`, { fix });
  } catch (err) {
    return result("markdown-accept", 0, `request failed: ${errorMessage(err)}`, { fix });
  }
}

async function checkMarkdownSuffix(url: string, o: Required<Omit<CheckOptions, "loadPlaywright">>): Promise<CheckResult> {
  const mdUrl = markdownSuffixUrl(url);
  const path = new URL(mdUrl).pathname;
  const fix = `Serve a markdown version at ${path} (agent-ready: withAgent rewrites *.md).`;
  try {
    const r = await get(mdUrl, "text/markdown, text/plain;q=0.9, */*;q=0.8", o);
    if (!r.ok) return result("markdown-suffix", 0, `${path} returned HTTP ${r.status}`, { fix, data: { url: mdUrl } });
    if ((isMarkdownContentType(r.contentType) && !looksLikeHtml(r.body)) || looksLikeMarkdown(r.body)) {
      return result("markdown-suffix", 1, `${path} served as ${describeType(r.contentType)}`, { data: { url: mdUrl } });
    }
    return result("markdown-suffix", 0, `${path} returned ${describeType(r.contentType)}, not markdown`, {
      fix,
      data: { url: mdUrl },
    });
  } catch (err) {
    return result("markdown-suffix", 0, `${path} failed: ${errorMessage(err)}`, { fix, data: { url: mdUrl } });
  }
}

async function checkLlmsTxt(origin: string, o: Required<Omit<CheckOptions, "loadPlaywright">>): Promise<CheckResult> {
  const fix = "Publish /llms.txt: an H1 title plus links to your key pages (agent-ready: llmsTxt route).";
  const url = `${origin}/llms.txt`;
  try {
    const r = await get(url, "text/plain, text/markdown;q=0.9, */*;q=0.8", o);
    if (!r.ok) return result("llms-txt", 0, `/llms.txt returned HTTP ${r.status}`, { fix });
    if (looksLikeHtml(r.body)) return result("llms-txt", 0, "/llms.txt returned an HTML page", { fix });
    const text = r.body.replace(/^﻿/, "").trimStart();
    const hasH1 = text.startsWith("# ");
    const links = (text.match(/\[[^\]\n]+\]\([^)\s]+\)/g) ?? []).length;
    const data = { url, links, bytes: r.body.length };
    if (hasH1 && links > 0) return result("llms-txt", 1, `found, ${links} link${links === 1 ? "" : "s"}`, { data });
    if (!hasH1 && links === 0) return result("llms-txt", 0.25, "found, but no `# ` title and no links", { fix, data });
    if (!hasH1) return result("llms-txt", 0.5, "found, but does not start with a `# ` title", { fix, data });
    return result("llms-txt", 0.5, "found, but contains no markdown links", { fix, data });
  } catch (err) {
    return result("llms-txt", 0, `/llms.txt failed: ${errorMessage(err)}`, { fix });
  }
}

async function checkRobots(
  origin: string,
  path: string,
  o: Required<Omit<CheckOptions, "loadPlaywright">>,
): Promise<CheckResult> {
  try {
    const r = await get(`${origin}/robots.txt`, "text/plain, */*;q=0.8", o);
    if (r.status === 404 || r.status === 410) return result("robots", 1, "no robots.txt (all crawlers allowed)");
    if (r.status >= 500) {
      return result("robots", 0, `robots.txt returned HTTP ${r.status}; crawlers treat that as "disallow all"`, {
        fix: "Make robots.txt return 200 (or 404).",
      });
    }
    if (!r.ok) return result("robots", 1, `robots.txt returned HTTP ${r.status} (treated as allow all)`);
    if (looksLikeHtml(r.body)) return result("robots", 1, "robots.txt is an HTML page (ignored by crawlers)");
    const access = checkAiBots(parseRobotsTxt(r.body), path);
    const blocked = access.filter((a) => !a.allowed);
    const data = { blocked: blocked.map((b) => b.bot), allowed: access.filter((a) => a.allowed).map((a) => a.bot) };
    if (blocked.length === 0) return result("robots", 1, `all ${AI_BOTS.length} AI bots allowed`, { data });
    const names = blocked.map((b) => (b.via === "wildcard" ? `${b.bot} (via *)` : b.bot)).join(", ");
    return result("robots", (access.length - blocked.length) / access.length, `blocks ${names}`, {
      fix: `Allow ${blocked.map((b) => b.bot).join(", ")} in robots.txt if you want AI agents to read the site.`,
      data,
    });
  } catch (err) {
    return result("robots", "skip", `could not fetch robots.txt: ${errorMessage(err)}`);
  }
}

function checkJsonLd(html: string): CheckResult {
  const fix = "Add <script type=\"application/ld+json\"> structured data (schema.org) to the server HTML.";
  const ld = findJsonLd(html);
  if (ld.count === 0) return result("json-ld", 0, "no JSON-LD in the server-rendered HTML", { fix });
  if (ld.valid === 0) return result("json-ld", 0.5, `${ld.count} JSON-LD block(s), none valid JSON`, { fix, data: ld });
  const types = ld.types.length ? ` (${ld.types.slice(0, 4).join(", ")})` : "";
  return result("json-ld", 1, `${ld.valid} block${ld.valid === 1 ? "" : "s"}${types}`, { data: ld });
}

function checkMarkdownLink(html: string, headers: Headers): CheckResult {
  const header = findMarkdownLinkHeader(headers.get("link"));
  if (header !== undefined) return result("markdown-link", 1, `Link header → ${header}`);
  const tag = findMarkdownLinkTag(html);
  if (tag !== undefined) return result("markdown-link", 1, `<link rel="alternate"> → ${tag}`);
  return result("markdown-link", 0, "no Link header or <link rel=\"alternate\" type=\"text/markdown\">", {
    fix: "Advertise the markdown URL with a Link header or <link rel=\"alternate\" type=\"text/markdown\"> (agent-ready: linkHeader / <AgentLinks>).",
  });
}

async function checkSsrRatio(
  url: string,
  html: string,
  o: Required<Omit<CheckOptions, "loadPlaywright">>,
  loader: PlaywrightLoader,
): Promise<CheckResult> {
  let pw;
  try {
    pw = await loader();
  } catch {
    pw = null;
  }
  if (!pw) {
    return result("ssr-ratio", "skip", "skipped: Playwright not installed (npm i -D playwright && npx playwright install chromium)");
  }
  const rendered = await renderedText(pw, url, { timeout: Math.max(o.timeout, 15000), userAgent: o.userAgent });
  if (!rendered.ok) return result("ssr-ratio", "skip", `skipped: browser render failed (${rendered.reason})`);
  const renderedLen = collapseWhitespace(rendered.text).length;
  const rawLen = visibleTextFromHtml(html).length;
  if (renderedLen === 0) return result("ssr-ratio", "skip", "skipped: rendered page has no text");
  const ratio = Math.min(1, rawLen / renderedLen);
  const pct = Math.round(ratio * 100);
  const data = { ratio: Number(ratio.toFixed(3)), rawTextLength: rawLen, renderedTextLength: renderedLen };
  if (ratio >= 0.5) return result("ssr-ratio", 1, `${pct}% of the rendered text is in the raw HTML`, { data });
  return result("ssr-ratio", ratio / 0.5, `only ${pct}% of the rendered text is in the raw HTML (needs JS)`, {
    status: "warn",
    fix: "Render content on the server (Server Components / SSR); agents rarely run JavaScript.",
    data,
  });
}

/** Run every check against `input`. Throws MainUrlError when the page itself cannot be fetched. */
export async function runChecks(input: string, opts: CheckOptions = {}): Promise<CheckReport> {
  const o = { timeout: opts.timeout ?? 10000, userAgent: opts.userAgent ?? defaultUserAgent() };
  const target = normalizeTargetUrl(input);

  let main: Fetched;
  try {
    main = await get(target.toString(), "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8", o);
  } catch (err) {
    throw new MainUrlError(`could not fetch ${target}: ${errorMessage(err)}`);
  }
  if (!main.ok) {
    const hint = main.status === 401 || main.status === 403 ? " (bot protection? AI agents likely get the same)" : "";
    throw new MainUrlError(`${target} returned HTTP ${main.status}${hint}`);
  }

  const finalUrl = main.url;
  const final = new URL(finalUrl);
  const html = main.body;

  const checks = await Promise.all([
    checkMarkdownAccept(finalUrl, o),
    checkMarkdownSuffix(finalUrl, o),
    checkLlmsTxt(final.origin, o),
    checkRobots(final.origin, final.pathname + final.search, o),
    Promise.resolve(checkJsonLd(html)),
    Promise.resolve(checkMarkdownLink(html, main.headers)),
    checkSsrRatio(finalUrl, html, o, opts.loadPlaywright ?? defaultLoader),
  ]);
  checks.sort((a, b) => CHECK_ORDER.indexOf(a.id) - CHECK_ORDER.indexOf(b.id));
  const score = computeScore(checks);
  return { version: readVersion(), url: target.toString(), finalUrl, ...score, checks };
}

function pad(s: string, width: number): string {
  return s + " ".repeat(Math.max(0, width - stripAnsi(s).length));
}

/** Human-readable report table. */
export function renderReport(report: CheckReport, opts: { colors?: Colors; min?: number } = {}): string {
  const c = opts.colors ?? createColors(false);
  const lines: string[] = [];
  lines.push(`${c.bold("agent-ready check")} ${report.finalUrl}`);
  lines.push("");
  const labelWidth = Math.max(...report.checks.map((x) => x.label.length));
  for (const ch of report.checks) {
    const symbol =
      ch.status === "pass" ? c.green("✓") : ch.status === "skip" ? c.dim("–") : ch.status === "warn" ? c.yellow("✗") : c.red("✗");
    const pts = ch.status === "skip" ? `–/${ch.weight}` : `${ch.points}/${ch.weight}`;
    const detail = ch.status === "skip" ? c.dim(ch.detail) : ch.detail;
    lines.push(`  ${symbol} ${pad(ch.label, labelWidth)}  ${pts.padStart(5)}  ${detail}`);
  }
  lines.push("");
  const colorScore = report.score >= 80 ? c.green : report.score >= 50 ? c.yellow : c.red;
  let scoreLine = `  ${c.bold("Score")} ${colorScore(c.bold(`${report.score}/100`))}`;
  if (report.possible < 100) scoreLine += c.dim(`  (${report.earned}/${report.possible} points; skipped checks not counted)`);
  lines.push(scoreLine);
  if (opts.min !== undefined && opts.min > 0) {
    lines.push(report.score >= opts.min ? c.green(`  ≥ --min ${opts.min}`) : c.red(`  below --min ${opts.min}`));
  }
  const lost = report.checks.filter((ch) => ch.status !== "skip" && ch.points < ch.weight);
  if (lost.length > 0) {
    lines.push("");
    lines.push(c.bold("  Lost points:"));
    for (const ch of lost) {
      const minus = `-${ch.weight - ch.points}`.padStart(3);
      lines.push(`  ${c.red(minus)}  ${ch.label}: ${ch.fix ?? ch.detail}`);
    }
  }
  return lines.join("\n") + "\n";
}

export interface CheckCommandOptions {
  url: string;
  json?: boolean;
  min?: number;
  timeout?: number;
  loadPlaywright?: PlaywrightLoader;
}

/** The `check` command. Returns the process exit code (0 ok, 1 below --min, 2 main URL unreachable). */
export async function runCheckCommand(opts: CheckCommandOptions, io: CliIo): Promise<number> {
  const c = createColors(io.color);
  const min = opts.min ?? 0;
  let report: CheckReport;
  try {
    report = await runChecks(opts.url, { timeout: opts.timeout, loadPlaywright: opts.loadPlaywright });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (opts.json) io.out(JSON.stringify({ url: opts.url, error: message, score: null }, null, 2) + "\n");
    else io.err(`${c.red("error")} ${message}\n`);
    return 2;
  }
  const passed = report.score >= min;
  if (opts.json) {
    io.out(JSON.stringify({ ...report, min, passed }, null, 2) + "\n");
  } else {
    io.out(renderReport(report, { colors: c, min }));
  }
  return passed ? 0 : 1;
}
