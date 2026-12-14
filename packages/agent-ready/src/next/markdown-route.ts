/**
 * Route handler for `app/agent-ready/[[...path]]/route.ts`:
 *
 *   export { GET, POST, OPTIONS } from "@aayan91/agent-ready/next/route";
 *
 * No `dynamic` export on purpose: a re-exported GET does not carry segment config, `dynamic` is
 * rejected when `cacheComponents` is enabled (Next 16), and GET route handlers are dynamic by default
 * since Next 15 anyway (this handler also reads `params` and `request.url`, which is runtime data).
 * Caching is delegated to the CDN through `Cache-Control: s-maxage` instead.
 */
import { MD_SUFFIX_FLAG, isExcluded, readBasePath, readRuntimeConfig } from "./config.js";
import { acceptPreference, fetchSameOrigin } from "./http.js";
import { context } from "./llms.js";
import { isResourceKind, serveResource } from "./resources.js";
import { INTERNAL_ROUTE, MCP_SEGMENT, RESOURCE_SEGMENT, SUFFIX_SEGMENT } from "./types.js";
import { cachedResponse } from "./cache.js";
import { servePreview } from "./preview.js";
import { MARKDOWN_TYPE, renderPage } from "./render.js";
import { mcpOptions, serveMcp } from "./mcp.js";

export type MarkdownRouteParams = { path?: string[] | string };
export interface MarkdownRouteContext {
  /** Next 16 passes params as a Promise; a plain object is accepted too. */
  params: Promise<MarkdownRouteParams> | MarkdownRouteParams;
}

async function segmentsOf(context?: MarkdownRouteContext): Promise<string[]> {
  const params = (await context?.params) ?? {};
  return params.path === undefined ? [] : typeof params.path === "string" ? params.path.split("/") : params.path;
}

export async function GET(request: Request, context?: MarkdownRouteContext): Promise<Response> {
  const segments = await segmentsOf(context);
  if (directHit(request, segments)) return notFound(request);
  return dispatch(request, segments);
}

/**
 * True when /agent-ready/... was requested by URL instead of reached through a rewrite. Route handlers
 * see the URL the client asked for, so a rewritten request never starts with the internal route.
 * Blocking direct hits keeps path rules in front of Next (proxy auth on /admin, say) from being bypassed
 * through /agent-ready/admin. The preview page is the one internal URL meant to be opened directly.
 */
function directHit(request: Request, segments: string[]): boolean {
  if (segments.length === 1 && segments[0] === ".preview") return false;
  const pathname = new URL(request.url).pathname;
  const base = readBasePath();
  return pathname === `${base}${INTERNAL_ROUTE}` || pathname.startsWith(`${base}${INTERNAL_ROUTE}/`);
}

/** POST is only used by the MCP endpoint (/mcp, rewritten to /agent-ready/.mcp). */
export async function POST(request: Request, context?: MarkdownRouteContext): Promise<Response> {
  const segments = await segmentsOf(context);
  if (segments.length === 1 && segments[0] === MCP_SEGMENT && !directHit(request, segments)) return serveMcp(request, ctxOf(request));
  return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
}

/** CORS preflight for browser-based MCP clients. */
export async function OPTIONS(request: Request, context?: MarkdownRouteContext): Promise<Response> {
  const segments = await segmentsOf(context);
  if (segments.length === 1 && segments[0] === MCP_SEGMENT) return mcpOptions();
  return new Response(null, { status: 204, headers: { Allow: "GET, HEAD" } });
}

function ctxOf(request: Request) {
  return context(request);
}

/**
 * Serves one internal path. `segments` are the catch-all params after /agent-ready:
 * `.preview`, `.mcp`, `.resource/<kind>`, `.md/<page...>` (explicit .md) or `<page...>` (Accept negotiation).
 * Exported for the Node adapter, which routes public URLs to the same segments.
 */
export async function dispatch(request: Request, segments: string[]): Promise<Response> {
  const ctx = ctxOf(request);
  const { config } = ctx;

  // Preview page (development by default): /agent-ready/.preview
  if (segments[0] === ".preview" && segments.length === 1) return servePreview(request, config);
  if (segments[0] === MCP_SEGMENT && segments.length === 1) return serveMcp(request, ctx);

  // Generated resources (robots.txt, llms.txt, sitemap.md, /.well-known/*): /agent-ready/.resource/<kind>
  if (segments[0] === RESOURCE_SEGMENT) {
    const kind = segments[1] ?? null;
    if (segments.length !== 2 || !isResourceKind(kind)) return notFound(request);
    return serveResource(kind, request, config);
  }

  // Explicit .md request: /agent-ready/.md/<page> (always markdown, whatever the Accept header says).
  const suffix = segments[0] === SUFFIX_SEGMENT;
  const pageSegments = suffix ? segments.slice(1) : segments;
  const path = pagePathFromParams(pageSegments.length ? pageSegments : undefined);
  if (path === null || isExcluded(path, config.exclude)) return notFound(request);

  const requestUrl = new URL(request.url);
  const explicit = suffix || requestUrl.searchParams.has(MD_SUFFIX_FLAG);
  const wantMarkdown = explicit || acceptPreference(request.headers.get("accept")) !== "html";
  const search = new URLSearchParams(requestUrl.searchParams);
  search.delete(MD_SUFFIX_FLAG);
  const query = search.toString();

  if (!wantMarkdown) {
    // The client mentioned markdown but prefers HTML (q-values): hand back the HTML page unchanged.
    const target = new URL(`${ctx.basePath}${path}${query ? `?${query}` : ""}`, ctx.origin);
    const page = await fetchSameOrigin(target, ctx.origin, "text/html");
    if (!page) return unavailable();
    const headers: Record<string, string> = { Vary: "Accept" };
    if (page.contentType) headers["Content-Type"] = page.contentType;
    if (page.cacheControl) headers["Cache-Control"] = page.cacheControl;
    return new Response(page.body, { status: page.status, headers });
  }

  // `agent-ready pages` asks for the converted version even when a hand-written file exists.
  const forceConverted = request.headers.get("x-agent-ready-source") === "converted";
  const rendered = await renderPage(ctx, path, { query, acceptLanguage: request.headers.get("accept-language") ?? "", forceConverted });
  if (rendered === "missing") return notFound(request);
  if (rendered === "unavailable") return unavailable();
  const response = cachedResponse(request, rendered.entry, rendered.timing);
  // Never let a shared cache keep the forced version in place of the hand-written one.
  if (forceConverted) response.headers.set("Cache-Control", "no-store");
  // Markdown chosen by user agent (serveMarkdownToBots), not by Accept or .md: caches must key on it.
  if (!explicit && !/text\/markdown/i.test(request.headers.get("accept") ?? "")) response.headers.set("Vary", "Accept, User-Agent");
  return response;
}

/**
 * Turns the catch-all param into an encoded page path ("/" for none), or null when it is unsafe:
 * empty segments ("//"), "." / "..", segments hiding "/", "\" or control chars (also after one more
 * round of percent-decoding, to catch double-encoded traversal) and scheme-like first segments.
 */
export function pagePathFromParams(raw: string[] | string | undefined): string | null {
  if (raw === undefined) return "/";
  const segments = typeof raw === "string" ? raw.split("/") : raw;
  if (segments.length === 0) return "/";
  for (const seg of segments) {
    if (typeof seg !== "string") return null;
    let decoded = seg;
    try {
      decoded = decodeURIComponent(seg);
    } catch {
      // keep the raw segment
    }
    for (const s of [seg, decoded]) {
      if (s === "" || s === "." || s === ".." || /[/\\]|[\u0000-\u001f\u007f]/.test(s)) return null;
    }
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(segments[0] ?? "")) return null;
  if (segments.length === 1 && segments[0]?.toLowerCase() === "index") return "/";
  return `/${segments.map((s) => encodeURIComponent(s)).join("/")}`;
}

/** Agent-friendly 404: says where to look instead. */
export function notFound(request?: Request): Response {
  let hints = "";
  try {
    const config = readRuntimeConfig(request?.url ?? "http://localhost/");
    const site = config.siteUrl;
    const where = config.sitemapMd ? [`- [Every page as markdown](${site}/sitemap.md)`] : [];
    if (config.llmsTxt) where.push(`- [Site index](${site}/llms.txt)`);
    if (config.mcp) where.push(`- [MCP server](${site}${config.mcp}): search_pages, read_page`);
    hints = `\nFind pages here:\n\n${where.join("\n")}\n`;
  } catch {
    /* no config: plain message */
  }
  return new Response(`# Not found\n\nNo markdown version is available for this page.\n${hints}`, {
    status: 404,
    headers: { "Content-Type": MARKDOWN_TYPE, Vary: "Accept", "Cache-Control": "public, s-maxage=60" },
  });
}

function unavailable(): Response {
  return new Response("# Temporarily unavailable\n\nThe page could not be fetched. Try again shortly.\n", {
    status: 502,
    headers: { "Content-Type": MARKDOWN_TYPE, "Cache-Control": "no-store", "Retry-After": "10" },
  });
}
