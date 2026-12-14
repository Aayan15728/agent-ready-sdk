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
import { relative } from "node:path";
import { detectProject, displayPath, remedyFor, SDK_CHECKS, type Project } from "./remediation.js";
import { writeReport } from "./report.js";
import { CHECK_ORDER, computeScore, result, type CheckResult } from "./score.js";
import { readVersion, userAgent as defaultUserAgent } from "./version.js";

export interface CheckOptions {
  /** Per-request timeout in ms. */
  timeout?: number;
  loadPlaywright?: PlaywrightLoader;
  userAgent?: string;
  /** The project the site is built from, so fixes can name its files (see detectProject). */
  project?: Project;
}

export interface CheckReport {
  version: string;
  /** Stack of the project in --cwd the fixes were written for ("other" when none was found). */
  stack?: string;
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

async function get(url: string, accept: string, opts: Opts): Promise<Fetched> {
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

async function checkMarkdownAccept(url: string, o: Opts): Promise<CheckResult> {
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

async function checkMarkdownSuffix(url: string, o: Opts): Promise<CheckResult> {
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

async function checkLlmsTxt(origin: string, o: Opts): Promise<CheckResult> {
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

async function checkRobots(path: string, robots: Promise<Fetched>): Promise<CheckResult> {
  try {
    const r = await robots;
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
  o: Opts,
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

type Opts = { timeout: number; userAgent: string };

/** Run a fetch, turning network errors into `null` so one flaky URL never aborts the whole report. */
async function tryGet(url: string, accept: string, o: Opts): Promise<Fetched | null> {
  try {
    return await get(url, accept, o);
  } catch {
    return null;
  }
}

function hasLinkRel(link: string | null, rel: string): boolean {
  if (!link) return false;
  return link.split(/,(?=\s*<)/).some((part) => new RegExp(`;\\s*rel="?[^";]*\\b${rel}\\b`, "i").test(part));
}

async function checkMarkdownHeaders(url: string, o: Opts): Promise<CheckResult> {
  const fix =
    "Send `Vary: Accept` and `Link: <page-url>; rel=\"canonical\"` with markdown responses so caches and search engines don't mix up the two versions (agent-ready does this).";
  const r = await tryGet(url, "text/markdown", o);
  if (!r) return result("markdown-headers", "skip", "skipped: markdown request failed");
  if (!r.ok || !(isMarkdownContentType(r.contentType) || looksLikeMarkdown(r.body))) {
    return result("markdown-headers", 0, "no markdown response to inspect", { fix });
  }
  const vary = /\baccept\b/i.test(r.headers.get("vary") ?? "");
  const canonical = hasLinkRel(r.headers.get("link"), "canonical");
  const tokens = r.headers.get("x-markdown-tokens");
  const data = { vary, canonical, tokens: tokens ? Number(tokens) : null };
  const extra = tokens ? `, ~${tokens} tokens` : "";
  if (vary && canonical) return result("markdown-headers", 1, `Vary: Accept + canonical Link${extra}`, { data });
  const missing = [vary ? "" : "Vary: Accept", canonical ? "" : "canonical Link"].filter(Boolean).join(" and ");
  return result("markdown-headers", vary || canonical ? 0.5 : 0, `missing ${missing}`, { fix, data });
}

const CONTENT_SIGNAL_RE = /^\s*content-signal\s*:\s*(.+)$/im;

async function checkContentSignal(main: Fetched, robots: Promise<Fetched>): Promise<CheckResult> {
  const fix =
    "Declare AI usage terms with a Content-Signal line in robots.txt, e.g. `Content-Signal: search=yes, ai-input=yes, ai-train=no` (agent-ready: contentSignals).";
  const header = main.headers.get("content-signal");
  let fromRobots: string | undefined;
  try {
    const r = await robots;
    if (r.ok && !looksLikeHtml(r.body)) fromRobots = CONTENT_SIGNAL_RE.exec(r.body)?.[1]?.trim();
  } catch {
    /* robots.txt unreachable: fall back to the header */
  }
  const value = fromRobots ?? header ?? undefined;
  if (!value) return result("content-signal", 0, "no Content-Signal in robots.txt or response headers", { fix });
  const where = fromRobots ? "robots.txt" : "header";
  const known = /\b(search|ai-input|ai-train)\s*=\s*(yes|no)\b/i.test(value);
  if (!known) return result("content-signal", 0.5, `${where}: "${value}" has no search/ai-input/ai-train=yes|no`, { fix });
  return result("content-signal", 1, `${where}: ${value}`, { data: { value, where } });
}

const SITEMAP_LINE_RE = /^\s*sitemap\s*:\s*(\S+)/gim;

/** Paths of a site's URLs, mapped onto `origin` (sitemaps often carry the production host). */
function onOrigin(loc: string, origin: string): string | null {
  try {
    const u = new URL(loc.trim());
    return `${origin}${u.pathname}${u.search}`;
  } catch {
    return null;
  }
}

async function checkSitemap(origin: string, robots: Promise<Fetched>, o: Opts): Promise<CheckResult> {
  const fix = "Publish a valid /sitemap.xml, reference it with a `Sitemap:` line in robots.txt, and keep every URL in it loading.";
  let robotsBody = "";
  try {
    const r = await robots;
    if (r.ok && !looksLikeHtml(r.body)) robotsBody = r.body;
  } catch {
    /* unreachable robots.txt: no Sitemap line */
  }
  const declared = [...robotsBody.matchAll(SITEMAP_LINE_RE)].map((m) => m[1]!);
  const xmlUrl = declared.find((d) => /\.xml(?:$|\?)/i.test(d)) ? onOrigin(declared.find((d) => /\.xml(?:$|\?)/i.test(d))!, origin) : null;
  const [xml, md] = await Promise.all([
    tryGet(xmlUrl ?? `${origin}/sitemap.xml`, "application/xml, text/xml;q=0.9, */*;q=0.5", o),
    tryGet(`${origin}/sitemap.md`, "text/markdown, text/plain;q=0.9", o),
  ]);
  const found: string[] = [];
  const issues: string[] = [];
  let locs: string[] = [];
  const xmlValid = !!xml?.ok && /<(urlset|sitemapindex)\b/i.test(xml.body);
  if (xmlValid) {
    found.push("sitemap.xml");
    locs = [...xml!.body.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((m) => m[1]!.replace(/&amp;/g, "&"));
    if (locs.length === 0) issues.push("sitemap.xml lists no URLs");
  } else if (xml?.ok) {
    issues.push(looksLikeHtml(xml.body) ? "/sitemap.xml returns an HTML page" : "/sitemap.xml is not a <urlset> or <sitemapindex>");
  } else {
    issues.push(`/sitemap.xml returned ${xml ? `HTTP ${xml.status}` : "no response"}`);
  }
  if (md?.ok && !looksLikeHtml(md.body) && /\]\(/.test(md.body)) found.push("sitemap.md");
  if (found.length === 0) return result("sitemap", 0, "no /sitemap.xml or /sitemap.md", { fix, data: { found, issues } });

  if (declared.length === 0) issues.push("robots.txt has no `Sitemap:` line");

  // Sample a few URLs: a sitemap full of 404s or redirects sends agents in circles.
  const pages = locs.filter((l) => !/\.xml(?:$|\?)/i.test(l));
  const sample = pages.length <= 3 ? pages : [pages[0]!, pages[Math.floor(pages.length / 2)]!, pages[pages.length - 1]!];
  const broken: string[] = [];
  await Promise.all(
    sample.map(async (loc) => {
      const url = onOrigin(loc, origin);
      if (!url) return void broken.push(loc);
      const r = await tryGet(url, "text/html,*/*;q=0.8", o);
      if (!r || !r.ok) broken.push(`${new URL(url).pathname} (${r ? `HTTP ${r.status}` : "no response"})`);
    }),
  );
  if (broken.length) issues.push(`${broken.length} of ${sample.length} sampled URLs fail: ${broken.join(", ")}`);

  let fraction = xmlValid ? 0.6 : 0.4;
  if (declared.length > 0) fraction += 0.2;
  if (sample.length > 0) fraction += 0.2 * ((sample.length - broken.length) / sample.length);
  else if (!xmlValid) fraction += 0.1;
  const count = locs.length ? ` (${locs.length} URL${locs.length === 1 ? "" : "s"})` : "";
  const ok = sample.length ? `, ${sample.length - broken.length}/${sample.length} sampled URLs load` : "";
  const lines = declared.length ? ", in robots.txt" : "";
  const detail = issues.length && fraction < 1 ? `${found.join(" + ")}${count}${lines}${ok}; ${issues.join("; ")}` : `${found.join(" + ")}${count}${lines}${ok}`;
  return result("sitemap", fraction, detail, { fix, data: { found, urls: locs.length, declared, sampled: sample.length, broken, issues } });
}

async function checkMcp(origin: string, o: Opts): Promise<CheckResult> {
  const fix = "Serve an MCP server and describe it at /.well-known/mcp/server-card.json (agent-ready: mcp, on by default).";
  const card = await tryGet(`${origin}/.well-known/mcp/server-card.json`, "application/json", o);
  let endpoint: string | null = null;
  let cardOk = false;
  let name: string | undefined;
  if (card?.ok) {
    try {
      const json = JSON.parse(card.body) as { transport?: { url?: string }; serverInfo?: { name?: string }; endpoints?: { url?: string }[] };
      name = json.serverInfo?.name;
      const raw = json.transport?.url ?? json.endpoints?.[0]?.url;
      if (raw) endpoint = new URL(raw, `${origin}/`).toString();
      cardOk = !!endpoint && !!name;
    } catch {
      /* not JSON */
    }
  }
  const target = endpoint ? onOrigin(endpoint, origin) ?? endpoint : `${origin}/mcp`;
  let initOk = false;
  try {
    const res = await fetch(target, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "user-agent": o.userAgent },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "agent-ready-check", version: readVersion() } },
      }),
      signal: AbortSignal.timeout(o.timeout),
    });
    const body = await readCapped(res);
    initOk = res.ok && /"serverInfo"\s*:/.test(body) && /"protocolVersion"\s*:/.test(body);
  } catch {
    initOk = false;
  }
  const path = new URL(target).pathname;
  const data = { card: cardOk, endpoint: target, initialize: initOk, name };
  if (cardOk && initOk) return result("mcp", 1, `${name} at ${path} answers initialize`, { data });
  if (initOk) return result("mcp", 0.6, `${path} answers initialize, but there is no valid server card`, { fix, data });
  if (cardOk) return result("mcp", 0.4, `server card found, but ${path} does not answer initialize`, { fix, data });
  return result("mcp", 0, "no MCP server card or endpoint", { fix, data });
}

async function checkNotFound(origin: string, o: Opts): Promise<CheckResult> {
  const probe = `/agent-ready-probe-${Math.random().toString(36).slice(2, 10)}`;
  const r = await tryGet(`${origin}${probe}`, "text/html,*/*;q=0.8", o);
  if (!r) return result("not-found", "skip", "skipped: probe request failed");
  const data = { probe, status: r.status };
  if (r.status === 404 || r.status === 410) return result("not-found", 1, `${probe} → HTTP ${r.status}`, { data });
  if (r.ok) {
    return result("not-found", 0, `${probe} → HTTP ${r.status} (soft 404)`, {
      fix: "Return a real 404 for unknown URLs (Next.js: notFound()); agents index soft-404 pages as content.",
      data,
    });
  }
  return result("not-found", 0.5, `${probe} → HTTP ${r.status}`, { fix: "Unknown URLs should return 404, not an error.", data });
}

async function checkAgentSkills(origin: string, o: Opts): Promise<CheckResult> {
  const fix =
    "Publish an Agent Skills index at /.well-known/agent-skills/index.json (agent-ready: discovery, on by default).";
  const r = await tryGet(`${origin}/.well-known/agent-skills/index.json`, "application/json", o);
  if (!r) return result("agent-skills", "skip", "skipped: request failed");
  if (!r.ok) return result("agent-skills", 0, `HTTP ${r.status}`, { fix });
  let json: { skills?: { name?: string }[] };
  try {
    json = JSON.parse(r.body) as typeof json;
  } catch {
    return result("agent-skills", 0, "index.json is not JSON", { fix });
  }
  const skills = Array.isArray(json.skills) ? json.skills : [];
  if (skills.length === 0) return result("agent-skills", 0.5, "index has no skills", { fix });
  const names = skills.map((sk) => sk.name).filter(Boolean).slice(0, 3).join(", ");
  return result("agent-skills", 1, `${skills.length} skill${skills.length === 1 ? "" : "s"} (${names})`, {
    data: { count: skills.length },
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

  const robots = get(`${final.origin}/robots.txt`, "text/plain, */*;q=0.8", o);
  robots.catch(() => undefined);
  const checks = await Promise.all([
    checkMarkdownAccept(finalUrl, o),
    checkMarkdownSuffix(finalUrl, o),
    checkLlmsTxt(final.origin, o),
    checkRobots(final.pathname + final.search, robots),
    Promise.resolve(checkJsonLd(html)),
    Promise.resolve(checkMarkdownLink(html, main.headers)),
    checkSsrRatio(finalUrl, html, o, opts.loadPlaywright ?? defaultLoader),
    checkMarkdownHeaders(finalUrl, o),
    checkContentSignal(main, robots),
    checkSitemap(final.origin, robots, o),
    checkNotFound(final.origin, o),
    checkAgentSkills(final.origin, o),
    checkMcp(final.origin, o),
  ]);
  checks.sort((a, b) => CHECK_ORDER.indexOf(a.id) - CHECK_ORDER.indexOf(b.id));
  if (opts.project) {
    for (const ch of checks) {
      if (ch.status === "skip" || ch.points >= ch.weight) continue;
      Object.assign(ch, remedyFor(ch.id, opts.project, ch.data));
    }
  }
  const score = computeScore(checks);
  return { version: readVersion(), ...(opts.project ? { stack: opts.project.stack } : {}), url: target.toString(), finalUrl, ...score, checks };
}

function pad(s: string, width: number): string {
  return s + " ".repeat(Math.max(0, width - stripAnsi(s).length));
}

/** Human-readable report table. */
export function renderReport(
  report: CheckReport,
  opts: { colors?: Colors; min?: number; project?: Project; shellCwd?: string } = {},
): string {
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
  lines.push(...renderFixes(report, c, opts.project, opts.shellCwd));
  return lines.join("\n") + "\n";
}

/** Checks that lost points, biggest gain first. */
export function lostChecks(report: CheckReport): CheckResult[] {
  return report.checks
    .filter((ch) => ch.status !== "skip" && ch.points < ch.weight)
    .sort((a, b) => b.weight - b.points - (a.weight - a.points) || CHECK_ORDER.indexOf(a.id) - CHECK_ORDER.indexOf(b.id));
}

export function wrap(text: string, width: number): string[] {
  const out: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/)) {
    if (line && line.length + 1 + word.length > width) {
      out.push(line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  if (line) out.push(line);
  return out;
}

/** Snippet lines keep their layout; prose lines are wrapped. */
export function looksLikeCode(line: string): boolean {
  return /^\s|^[<{}"\]\[]|^(import|export|const|app\.|User-agent|Allow|Disallow|Content-Signal|Sitemap|Link):?|=>|;\s*$|^#|^- \[/.test(line);
}

/** The "Fix first" list: what failed, why it matters, where the fix goes, how. */
function renderFixes(report: CheckReport, c: Colors, project?: Project, shellCwd?: string): string[] {
  const lost = lostChecks(report);
  if (lost.length === 0) return [];
  const out = ["", c.bold("  Fix first (biggest gains first):")];
  const auto = lost.filter((ch) => ch.autoFix);
  if (auto.length > 1) {
    const pts = auto.reduce((n, ch) => n + ch.weight - ch.points, 0);
    out.push(`  ${c.green("→")} ${c.bold("npx @aayan91/agent-ready init")} fixes ${auto.length} of these (up to +${pts} points) in one step.`);
  }
  const undeployed = project?.wired ? lost.filter((ch) => SDK_CHECKS.includes(ch.id)) : [];
  if (undeployed.length > 1) {
    const file = project!.nextConfig ?? project!.server ?? "this project";
    out.push(
      `  ${c.yellow("!")} agent-ready is set up in ${file}, yet ${undeployed.length} checks it handles fail on this URL:\n` +
        `    the site is probably not running this code yet. Deploy it, or check the URL is this project's.`,
    );
  }
  const pad8 = "              ";
  lost.forEach((ch, i) => {
    const gain = `+${ch.weight - ch.points}`;
    const meta = [ch.effort ? `~${ch.effort}` : "", ch.autoFix ? "auto-fix: npx @aayan91/agent-ready init" : ""].filter(Boolean).join(" · ");
    out.push("");
    out.push(`  ${String(i + 1).padStart(2)}. ${c.green(gain.padStart(3))}  ${c.bold(ch.label)}${meta ? c.dim(`  ${meta}`) : ""}`);
    out.push(`       ${c.dim("What ")}  ${ch.detail}`);
    if (ch.why) out.push(`       ${c.dim("Why  ")}  ${wrap(ch.why, 84).join(`\n${pad8}`)}`);
    if (ch.where?.length) {
      const files = project && shellCwd ? ch.where.map((w) => displayPath(project, w, shellCwd)) : ch.where;
      out.push(`       ${c.dim("Where")}  ${files.join(", ")}`);
    }
    const how = (ch.how ?? ch.fix ?? "").split("\n").flatMap((l) => (looksLikeCode(l) ? [l] : wrap(l, 84)));
    out.push(`       ${c.dim("How  ")}  ${how.join(`\n${pad8}`)}`);
  });
  return out;
}

export interface CheckCommandOptions {
  url: string;
  json?: boolean;
  min?: number;
  timeout?: number;
  loadPlaywright?: PlaywrightLoader;
  /** Project directory whose files the fixes should name (default: the shell's cwd). */
  cwd?: string;
  /** Write report.md, scores.json and badge.svg to this folder. */
  reportDir?: string;
}

/** The `check` command. Returns the process exit code (0 ok, 1 below --min, 2 main URL unreachable). */
export async function runCheckCommand(opts: CheckCommandOptions, io: CliIo): Promise<number> {
  const c = createColors(io.color);
  const min = opts.min ?? 0;
  const project = detectProject(opts.cwd ?? io.cwd);
  let report: CheckReport;
  try {
    report = await runChecks(opts.url, { timeout: opts.timeout, loadPlaywright: opts.loadPlaywright, project });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (opts.json) io.out(JSON.stringify({ url: opts.url, error: message, score: null }, null, 2) + "\n");
    else io.err(`${c.red("error")} ${message}\n`);
    return 2;
  }
  const passed = report.score >= min;
  const written = opts.reportDir ? writeReport(opts.reportDir, report) : null;
  if (opts.json) {
    io.out(JSON.stringify({ ...report, min, passed, ...(written ? { comparison: written.comparison, files: written.files } : {}) }, null, 2) + "\n");
  } else {
    io.out(renderReport(report, { colors: c, min, project, shellCwd: io.cwd }));
    if (written) {
      const cmp = written.comparison;
      if (cmp) {
        const d = cmp.current - cmp.previous;
        const tone = d > 0 ? c.green : d < 0 ? c.red : c.dim;
        io.out(`\n  ${c.bold("Since last report")} ${cmp.previous} → ${cmp.current} ${tone(`(${d >= 0 ? "+" : ""}${d})`)}\n`);
        if (cmp.fixed.length) io.out(`  ${c.green("improved")} ${cmp.fixed.join(", ")}\n`);
        if (cmp.regressed.length) io.out(`  ${c.red("got worse")} ${cmp.regressed.join(", ")}\n`);
      }
      io.out(`\n  Report written to ${relative(io.cwd, opts.reportDir!) || "."}/ (report.md, scores.json, badge.svg)\n`);
    }
  }
  return passed ? 0 : 1;
}
