/**
 * Route handler factories for `app/llms.txt/route.ts` and `app/llms-full.txt/route.ts`:
 *
 *   import { llmsTxt } from "agent-ready/next";
 *   export const GET = llmsTxt({ title: "Acme", description: "..." });
 *
 * Pages come from `routes` or from the same-origin /sitemap.xml. Every page is fetched from the
 * request origin (never another host) with bounded concurrency; excluded paths are skipped.
 */
import { buildLlmsTxt, extractMeta, htmlToMarkdown, parseSitemap, type LlmsPage } from "../core/index.js";
import { isExcluded, readBasePath, readRuntimeConfig } from "./config.js";
import { fetchSameOrigin, mapLimit } from "./http.js";
import { cachedText } from "./cache.js";
import type { ResolvedAgentReadyOptions } from "./types.js";

export interface LlmsTxtOptions {
  title: string;
  description?: string;
  /** Page paths ("/pricing") or absolute URLs on the site. Defaults to the URLs in /sitemap.xml. */
  routes?: string[];
}

export interface LlmsFullTxtOptions extends LlmsTxtOptions {
  /** Maximum number of pages inlined. Default 50. */
  limit?: number;
}

export type RouteHandler = (request: Request) => Promise<Response>;

const CONCURRENCY = 5;
const MAX_CHILD_SITEMAPS = 10;
const TEXT_TYPE = "text/plain; charset=utf-8";

export function llmsTxt(options: LlmsTxtOptions): RouteHandler {
  return async function GET(request: Request): Promise<Response> {
    const ctx = context(request);
    return cachedText(request, `llms:${JSON.stringify(options)}`, ctx.config.cacheTtl, async () => {
    const paths = await resolvePaths(ctx, options.routes);
    const pages = await mapLimit(paths, CONCURRENCY, async (path): Promise<LlmsPage | null> => {
      const html = await fetchHtml(ctx, path);
      if (html === null) return null;
      const url = pageUrl(ctx, path);
      const meta = extractMeta(html, url);
      return { url, title: meta.title, description: meta.description };
    });
    const body = buildLlmsTxt({
      title: options.title,
      description: options.description,
      pages: pages.filter((p): p is LlmsPage => p !== null),
      markdownLinks: true,
    });
    return { body, headers: { "Content-Type": TEXT_TYPE } };
    });
  };
}

export function llmsFullTxt(options: LlmsFullTxtOptions): RouteHandler {
  const limit = Math.max(0, Math.floor(options.limit ?? 50));
  return async function GET(request: Request): Promise<Response> {
    const ctx = context(request);
    return cachedText(request, `llms-full:${limit}:${JSON.stringify(options)}`, ctx.config.cacheTtl, async () => {
    const paths = (await resolvePaths(ctx, options.routes)).slice(0, limit);
    const docs = await mapLimit(paths, CONCURRENCY, async (path) => {
      const html = await fetchHtml(ctx, path);
      if (html === null) return null;
      return htmlToMarkdown(html, { url: pageUrl(ctx, path) }).markdown.trim();
    });
    const header = [`# ${options.title}`, options.description ? `> ${options.description}` : ""].filter(Boolean).join("\n\n");
    const body = [header, ...docs.filter((d): d is string => !!d)].join("\n\n---\n\n");
    return { body: `${body}\n`, headers: { "Content-Type": TEXT_TYPE } };
    });
  };
}

export interface Ctx {
  origin: string;
  config: ResolvedAgentReadyOptions;
  basePath: string;
  site: URL;
}

export function context(request: Request): Ctx {
  const config = readRuntimeConfig(request.url);
  return { origin: new URL(request.url).origin, config, basePath: readBasePath(), site: new URL(config.siteUrl) };
}

export function pageUrl(ctx: Ctx, path: string): string {
  return `${ctx.config.siteUrl}${path === "/" ? "/" : path}`;
}

export async function fetchHtml(ctx: Ctx, path: string): Promise<string | null> {
  const page = await fetchSameOrigin(new URL(`${ctx.basePath}${path}`, ctx.origin), ctx.origin, "text/html");
  return page?.isHtml ? page.body : null;
}

/** Ordered, de-duplicated, non-excluded page paths (relative to siteUrl / basePath). */
export async function resolvePaths(ctx: Ctx, routes: string[] | undefined): Promise<string[]> {
  const raw = routes ?? (await sitemapPaths(ctx));
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of raw) {
    const path = toSitePath(ctx, entry);
    if (path === null || seen.has(path) || isExcluded(path, ctx.config.exclude)) continue;
    seen.add(path);
    out.push(path);
  }
  return out;
}

/**
 * Maps a route or sitemap URL to a site path. Absolute URLs must be on siteUrl's host or the request's
 * host (sitemaps often carry the production host while running on a preview/localhost); the path part
 * under siteUrl's pathname (or basePath) is kept. Anything else is dropped.
 */
function toSitePath(ctx: Ctx, entry: string): string | null {
  let url: URL;
  try {
    url = new URL(entry.trim(), `${ctx.origin}/`);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  const requestHost = new URL(ctx.origin).host;
  if (url.host !== ctx.site.host && url.host !== requestHost) return null;
  let pathname = url.pathname;
  for (const prefix of [ctx.site.pathname.replace(/\/+$/, ""), ctx.basePath]) {
    if (prefix && (pathname === prefix || pathname.startsWith(`${prefix}/`))) {
      pathname = pathname.slice(prefix.length) || "/";
      break;
    }
  }
  if (pathname.length > 1) pathname = pathname.replace(/\/+$/, "");
  if (pathname.split("/").some((s) => s === "." || s === "..")) return null;
  return pathname;
}

async function sitemapPaths(ctx: Ctx): Promise<string[]> {
  const urls = await fetchSitemap(ctx, `${ctx.basePath}/sitemap.xml`);
  if (urls === null) return ["/"];
  const pages: string[] = [];
  let children = 0;
  for (const u of urls) {
    if (/\.xml(?:$|\?)/i.test(u)) {
      // Sitemap index: follow child sitemaps on our own host (rewritten to the request origin).
      if (children++ >= MAX_CHILD_SITEMAPS) continue;
      const child = sameOriginUrl(ctx, u);
      const childUrls = child ? await fetchSitemap(ctx, child) : null;
      if (childUrls) pages.push(...childUrls.filter((c) => !/\.xml(?:$|\?)/i.test(c)));
    } else {
      pages.push(u);
    }
  }
  return pages.length > 0 ? pages : ["/"];
}

function sameOriginUrl(ctx: Ctx, entry: string): string | null {
  try {
    const url = new URL(entry);
    if (url.host !== ctx.site.host && url.host !== new URL(ctx.origin).host) return null;
    return `${url.pathname}${url.search}`;
  } catch {
    return null;
  }
}

async function fetchSitemap(ctx: Ctx, pathAndQuery: string): Promise<string[] | null> {
  const res = await fetchSameOrigin(new URL(pathAndQuery, ctx.origin), ctx.origin, "application/xml, text/xml;q=0.9, */*;q=0.8");
  if (!res || res.status < 200 || res.status >= 300) return null;
  try {
    return parseSitemap(res.body);
  } catch {
    return null;
  }
}
