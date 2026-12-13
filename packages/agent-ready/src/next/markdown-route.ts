/**
 * Route handler for `app/agent-ready/[[...path]]/route.ts`:
 *
 *   export { GET } from "agent-ready/next/markdown-route";
 *
 * No `dynamic` export on purpose: a re-exported GET does not carry segment config, `dynamic` is
 * rejected when `cacheComponents` is enabled (Next 16), and GET route handlers are dynamic by default
 * since Next 15 anyway (this handler also reads `params` and `request.url`, which is runtime data).
 * Caching is delegated to the CDN through `Cache-Control: s-maxage` instead.
 */
import { htmlToMarkdown } from "../core/index.js";
import { CACHE_CONTROL, MD_SUFFIX_FLAG, isExcluded, readBasePath, readRuntimeConfig } from "./config.js";
import { acceptPreference, fetchSameOrigin } from "./http.js";
import { isResourceKind, readOverride, serveResource, signalHeaders } from "./resources.js";
import { RESOURCE_SEGMENT, SUFFIX_SEGMENT } from "./types.js";
import { cachedResponse, etagFor, ms, sharedCache } from "./cache.js";
import { servePreview } from "./preview.js";

export type MarkdownRouteParams = { path?: string[] | string };
export interface MarkdownRouteContext {
  /** Next 16 passes params as a Promise; a plain object is accepted too. */
  params: Promise<MarkdownRouteParams> | MarkdownRouteParams;
}

const MARKDOWN_TYPE = "text/markdown; charset=utf-8";

export async function GET(request: Request, context?: MarkdownRouteContext): Promise<Response> {
  const requestUrl = new URL(request.url);
  const config = readRuntimeConfig(request.url);
  const basePath = readBasePath();
  const params = (await context?.params) ?? {};

  const segments = params.path === undefined ? [] : typeof params.path === "string" ? params.path.split("/") : params.path;

  // Preview page (development by default): /agent-ready/.preview
  if (segments[0] === ".preview" && segments.length === 1) return servePreview(request, config);

  // Generated resources (robots.txt, sitemap.md, /.well-known/*): /agent-ready/.resource/<kind>
  if (segments[0] === RESOURCE_SEGMENT) {
    const kind = segments[1] ?? null;
    if (segments.length !== 2 || !isResourceKind(kind)) return notFound();
    return serveResource(kind, request, config);
  }

  // Explicit .md request: /agent-ready/.md/<page> (always markdown, whatever the Accept header says).
  const suffix = segments[0] === SUFFIX_SEGMENT;
  const pageSegments = suffix ? segments.slice(1) : segments;
  const path = pagePathFromParams(pageSegments.length ? pageSegments : undefined);
  if (path === null || isExcluded(path, config.exclude)) return notFound();

  const explicit = suffix || requestUrl.searchParams.has(MD_SUFFIX_FLAG);
  const wantMarkdown = explicit || acceptPreference(request.headers.get("accept")) !== "html";

  const search = new URLSearchParams(requestUrl.searchParams);
  search.delete(MD_SUFFIX_FLAG);
  const query = search.toString();
  const target = new URL(`${basePath}${path}${query ? `?${query}` : ""}`, requestUrl.origin);
  if (target.origin !== requestUrl.origin || target.pathname !== `${basePath}${path}`) return notFound();

  const t0 = performance.now();
  const cache = sharedCache(config.cacheTtl);
  const cacheKey = `md:${basePath}${path}?${query}|${request.headers.get("accept-language") ?? ""}`;
  // `agent-ready pages` asks for the converted version even when a hand-written file exists.
  const forceConverted = request.headers.get("x-agent-ready-source") === "converted";
  if (wantMarkdown && !forceConverted) {
    const hit = cache.get(cacheKey);
    if (hit) return cachedResponse(request, hit, `cache;desc="hit", total;dur=${ms(t0)}`);
  }

  const canonical = `${config.siteUrl}${path === "/" ? "/" : path}`;
  const markdownHeaders = (markdown: string): Record<string, string> => ({
    "Content-Type": MARKDOWN_TYPE,
    Vary: "Accept",
    "Cache-Control": CACHE_CONTROL,
    // Points search engines at the HTML original so the markdown twin never competes with it.
    Link: `<${canonical}>; rel="canonical"`,
    "x-markdown-tokens": String(Math.round(markdown.length / 4)),
    ...signalHeaders(config),
  });

  // A hand-written markdown file (markdown.dir) replaces the converted version for this page.
  if (wantMarkdown && !forceConverted) {
    const override = await readOverride(config, path);
    if (override !== null) {
      const entry = { body: override, headers: { ...markdownHeaders(override), "X-Markdown-Source": "hand-written" }, etag: etagFor(override) };
      cache.set(cacheKey, entry);
      return cachedResponse(request, entry, `override;desc="hand-written", total;dur=${ms(t0)}`);
    }
  }

  const tFetch = performance.now();
  const page = await fetchSameOrigin(target, requestUrl.origin, "text/html");
  const fetchMs = ms(tFetch);

  if (!wantMarkdown) {
    // The client asked for markdown but prefers HTML (q-values): hand back the HTML page unchanged.
    if (!page) return notFound();
    const headers: Record<string, string> = { Vary: "Accept" };
    if (page.contentType) headers["Content-Type"] = page.contentType;
    if (page.cacheControl) headers["Cache-Control"] = page.cacheControl;
    return new Response(page.body, { status: page.status, headers });
  }

  if (!page || !page.isHtml) return notFound();

  const tConvert = performance.now();
  const { markdown } = htmlToMarkdown(page.body, { url: canonical });
  const convertMs = ms(tConvert);
  const entry = { body: markdown, headers: { ...markdownHeaders(markdown), "X-Markdown-Source": "converted" }, etag: etagFor(markdown) };
  if (!forceConverted) cache.set(cacheKey, entry);
  return cachedResponse(request, entry, `fetch;dur=${fetchMs}, convert;dur=${convertMs}, total;dur=${ms(t0)}`);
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

function notFound(): Response {
  return new Response("# Not found\n\nNo markdown version is available for this page.\n", {
    status: 404,
    headers: { "Content-Type": MARKDOWN_TYPE, Vary: "Accept", "Cache-Control": "public, s-maxage=60" },
  });
}
