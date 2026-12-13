/**
 * Page → markdown, shared by the markdown route, the MCP server and the Node adapter.
 * Order: in-memory cache, hand-written file (markdown.dir), then a same-origin fetch + conversion.
 */
import { htmlToMarkdown } from "../core/index.js";
import { CACHE_CONTROL } from "./config.js";
import { fetchSameOrigin } from "./http.js";
import { etagFor, ms, sharedCache, type CachedBody } from "./cache.js";
import { readOverride, signalHeaders } from "./resources.js";
import type { Ctx } from "./llms.js";

export const MARKDOWN_TYPE = "text/markdown; charset=utf-8";

export interface RenderOptions {
  /** Query string (no "?") passed to the page. */
  query?: string;
  /** Part of the cache key: pages may render per language. */
  acceptLanguage?: string;
  /** Skip the cache and the hand-written file (used by `agent-ready pages`). */
  forceConverted?: boolean;
}

export interface Rendered {
  entry: CachedBody;
  /** Server-Timing value. */
  timing: string;
}

/** "missing": no public HTML page there (404). "unavailable": the page could not be fetched (5xx). */
export type RenderFailure = "missing" | "unavailable";

const inflight = new Map<string, Promise<Rendered | RenderFailure>>();

/** Primary language tag only ("en-US,en;q=0.9" → "en"), so the cache key space stays small. */
export function primaryLanguage(header: string | null | undefined): string {
  const first = (header ?? "").split(",")[0]?.split(";")[0]?.trim().toLowerCase() ?? "";
  return /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/.test(first) ? first.split("-")[0]! : "";
}

export function canonicalUrl(ctx: Ctx, path: string): string {
  return `${ctx.config.siteUrl}${path === "/" ? "/" : path}`;
}

export function markdownHeaders(ctx: Ctx, path: string, markdown: string, source: "hand-written" | "converted"): Record<string, string> {
  return {
    "Content-Type": MARKDOWN_TYPE,
    Vary: "Accept",
    "Cache-Control": CACHE_CONTROL,
    // Points search engines at the HTML original so the markdown twin never competes with it.
    Link: `<${canonicalUrl(ctx, path)}>; rel="canonical"`,
    "x-markdown-tokens": String(Math.round(markdown.length / 4)),
    "X-Markdown-Source": source,
    ...signalHeaders(ctx.config),
  };
}

/** Markdown for a validated, non-excluded page path. Concurrent requests for one page share one render. */
export async function renderPage(ctx: Ctx, path: string, opts: RenderOptions = {}): Promise<Rendered | RenderFailure> {
  const t0 = performance.now();
  const query = opts.query ?? "";
  const lang = primaryLanguage(opts.acceptLanguage);
  const cache = sharedCache(ctx.config.cacheTtl);
  const key = `md:${ctx.origin}${ctx.basePath}${path}?${query}|${lang}`;

  if (!opts.forceConverted) {
    const hit = cache.get(key);
    if (hit) return { entry: hit, timing: `cache;desc="hit", total;dur=${ms(t0)}` };
    const override = await readOverride(ctx.config, path);
    if (override !== null) {
      const entry = { body: override, headers: markdownHeaders(ctx, path, override, "hand-written"), etag: etagFor(override) };
      cache.set(key, entry);
      return { entry, timing: `override;desc="hand-written", total;dur=${ms(t0)}` };
    }
    let pending = inflight.get(key);
    if (!pending) {
      pending = convert(ctx, path, query, opts.acceptLanguage).finally(() => inflight.delete(key));
      inflight.set(key, pending);
    }
    const result = await pending;
    if (typeof result !== "string") cache.set(key, result.entry);
    return result;
  }
  return convert(ctx, path, query, opts.acceptLanguage);
}

async function convert(ctx: Ctx, path: string, query: string, acceptLanguage: string | undefined): Promise<Rendered | RenderFailure> {
  const t0 = performance.now();
  const target = new URL(`${ctx.basePath}${path}${query ? `?${query}` : ""}`, ctx.origin);
  if (target.origin !== ctx.origin || target.pathname !== `${ctx.basePath}${path}`) return "missing";
  const headers: Record<string, string> = acceptLanguage ? { "accept-language": acceptLanguage } : {};
  const page = await fetchSameOrigin(target, ctx.origin, "text/html", undefined, headers);
  const fetchMs = ms(t0);
  if (!page) return "unavailable";
  if (page.status >= 500) return "unavailable";
  if (!page.isHtml) return "missing";

  const tConvert = performance.now();
  const { markdown } = htmlToMarkdown(page.body, { url: canonicalUrl(ctx, path) });
  const convertMs = ms(tConvert);
  const entry = { body: markdown, headers: markdownHeaders(ctx, path, markdown, "converted"), etag: etagFor(markdown) };
  return { entry, timing: `fetch;dur=${fetchMs}, convert;dur=${convertMs}, total;dur=${ms(t0)}` };
}
