import type { NextConfig } from "next";
import { BASE_PATH_ENV, contentSignalValue, excludeLookahead, isExcluded, resolveOptions } from "./config.js";
import { API_CATALOG_PATH, ARD_PATH, OPENAPI_PATH, SKILLS_INDEX_PATH, skillMdPath } from "./resources.js";
import {
  CONFIG_ENV,
  INTERNAL_HEADER,
  INTERNAL_ROUTE,
  RESOURCE_SEGMENT,
  SUFFIX_SEGMENT,
  type AgentReadyOptions,
  type ResolvedAgentReadyOptions,
} from "./types.js";

type Rewrite = { source: string; destination: string; basePath?: false; locale?: false; has?: RouteHas[]; missing?: RouteHas[] };
type RouteHas = { type: "header" | "cookie" | "query"; key: string; value?: string } | { type: "host"; key?: undefined; value: string };
type Header = { source: string; basePath?: false; locale?: false; headers: { key: string; value: string }[]; has?: RouteHas[]; missing?: RouteHas[] };
type RewritesObject = { beforeFiles?: Rewrite[]; afterFiles?: Rewrite[]; fallback?: Rewrite[] };

/** `next.config` may export a config object or a (phase, ctx) => config function. */
export type NextConfigFunction = (
  phase: string,
  ctx: { defaultConfig: NextConfig },
) => NextConfig | Promise<NextConfig>;

/** Matches "Accept" headers that mention text/markdown. `has` values are regexes anchored as ^...$. */
const ACCEPT_MARKDOWN = ".*text/markdown.*";

/**
 * Wraps a Next.js config so every HTML page gets a markdown twin:
 * - `/page.md` and `/index.md` (home) -> markdown, regardless of Accept
 * - `Accept: text/markdown` on `/page` -> markdown (the handler checks q-values and may serve HTML)
 * - opt-in user agents (`serveMarkdownToBots`) -> markdown
 * - `Link: </page.md>; rel="alternate"; type="text/markdown"` on HTML pages (linkHeader, default true)
 */
export function withAgent(nextConfig: NextConfig, options: AgentReadyOptions): NextConfig;
export function withAgent(nextConfig: NextConfigFunction, options: AgentReadyOptions): NextConfigFunction;
export function withAgent(
  nextConfig: NextConfig | NextConfigFunction | undefined,
  options: AgentReadyOptions,
): NextConfig | NextConfigFunction;
export function withAgent(
  nextConfig: NextConfig | NextConfigFunction | undefined,
  options: AgentReadyOptions,
): NextConfig | NextConfigFunction {
  // Resolve eagerly so a bad siteUrl fails at config load, not at request time.
  const resolved = resolveOptions(options);
  if (typeof nextConfig === "function") {
    const fn = nextConfig;
    return async (phase, ctx) => applyAgent((await fn(phase, ctx)) ?? {}, resolved);
  }
  return applyAgent(nextConfig ?? {}, resolved);
}

function applyAgent(config: NextConfig, resolved: ResolvedAgentReadyOptions): NextConfig {
  const basePath = typeof config.basePath === "string" && config.basePath !== "/" ? config.basePath.replace(/\/+$/, "") : "";
  const json = JSON.stringify(resolved);
  // Also set it on this process: helps when the package is not bundled (serverExternalPackages) and
  // the server runs in the process that loaded next.config (next start / next dev).
  process.env[CONFIG_ENV] = json;
  process.env[BASE_PATH_ENV] = basePath;

  const userRewrites = config.rewrites;
  const userHeaders = config.headers;
  const ours = buildRewrites(resolved);
  const linkHeaders = buildLinkHeaders(resolved, basePath);

  const next: NextConfig = {
    ...config,
    ...(resolved.markdown.dir ? { outputFileTracingIncludes: withTracing(config.outputFileTracingIncludes, resolved.markdown.dir) } : {}),
    env: { ...config.env, [CONFIG_ENV]: json, [BASE_PATH_ENV]: basePath },
    async rewrites() {
      const existing = userRewrites ? await userRewrites() : undefined;
      return mergeRewrites(existing as Rewrite[] | RewritesObject | undefined, ours) as never;
    },
  };
  if (linkHeaders.length > 0 || userHeaders) {
    next.headers = async () => {
      const existing = userHeaders ? ((await userHeaders()) as Header[]) : [];
      // Ours first: for the same header key Next lets the LAST matching rule win, so a user-defined
      // Link header keeps precedence over ours.
      return [...linkHeaders, ...(existing ?? [])] as never;
    };
  }
  return next;
}

/** Ships hand-written markdown files with the internal route (serverless output tracing). */
function withTracing(existing: NextConfig["outputFileTracingIncludes"], dir: string): Record<string, string[]> {
  const out: Record<string, string[]> = { ...(existing ?? {}) };
  const glob = `./${dir}/**/*.md`;
  for (const key of [`${INTERNAL_ROUTE}/[[...path]]`, `${INTERNAL_ROUTE}/**`]) out[key] = [...(out[key] ?? []), glob];
  return out;
}

/** Merges our rules into beforeFiles, preserving every user rule and the user's chosen shape. */
export function mergeRewrites(
  existing: Rewrite[] | RewritesObject | undefined | null,
  ours: Rewrite[],
): Required<RewritesObject> {
  if (!existing) return { beforeFiles: [...ours], afterFiles: [], fallback: [] };
  if (Array.isArray(existing)) {
    // A plain array means "afterFiles" in Next.js.
    return { beforeFiles: [...ours], afterFiles: [...existing], fallback: [] };
  }
  return {
    // Ours run first: they only match .md / markdown-Accept / opted-in bot requests and never match
    // excluded paths, so they cannot shadow normal user rewrites.
    beforeFiles: [...ours, ...(existing.beforeFiles ?? [])],
    afterFiles: [...(existing.afterFiles ?? [])],
    fallback: [...(existing.fallback ?? [])],
  };
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Rewrite rules (path-to-regexp 6 syntax as compiled by Next 16, verified in tests with Next's own
 * matcher). Every rule has `missing: [INTERNAL_HEADER]` so the handler's own HTML fetch never loops.
 *
 * - `/:path(<lookahead>.+)\\.md` : the `.md` suffix. A custom-regex param is used (rather than
 *   `/:path*.md`, which also parses in path-to-regexp 6) so the exclude lookahead can be embedded.
 * - `/:path(<lookahead>(?:.*\/)?[^/.]+)` : Accept/bot rules. The last segment must not contain a dot,
 *   so files like /robots.txt, /sitemap.xml, /llms.txt or /favicon.ico are never rewritten.
 * - Excluded globs (defaults /api/**, /agent-ready/**, /_next/** plus the user's) are compiled into a
 *   negative lookahead, so excluded pages keep serving HTML. The handler also returns 404 for them.
 *   Excluding /agent-ready/** also stops rewritten paths from matching again (beforeFiles chain).
 */
export function buildRewrites(resolved: ResolvedAgentReadyOptions): Rewrite[] {
  const la = excludeLookahead(resolved.exclude);
  const missing: RouteHas[] = [{ type: "header", key: INTERNAL_HEADER }];
  const homeExcluded = isExcluded("/", resolved.exclude);
  const pagePattern = `/:path(${la}(?:.*/)?[^/.]+)`;
  const rules: Rewrite[] = [];
  const resource = (source: string, kind: string) =>
    rules.push({ source, destination: `${INTERNAL_ROUTE}/${RESOURCE_SEGMENT}/${kind}`, missing });

  // Generated resources first, so e.g. /sitemap.md is not taken by the .md suffix rule.
  resource("/sitemap.md", "sitemap-md");
  if (resolved.robots) resource("/robots.txt", "robots");
  if (resolved.discovery) {
    resource(SKILLS_INDEX_PATH, "skills");
    resource(skillMdPath(resolved), "skill-md");
    resource(ARD_PATH, "ard");
  }
  if (resolved.apiCatalog) {
    resource(API_CATALOG_PATH, "api-catalog");
    resource(OPENAPI_PATH, "openapi");
  }

  if (resolved.markdown.suffix) {
    if (!homeExcluded) {
      rules.push({ source: "/index.md", destination: `${INTERNAL_ROUTE}/${SUFFIX_SEGMENT}`, missing });
    }
    rules.push({
      source: `/:path(${la}.+)\\.md`,
      destination: `${INTERNAL_ROUTE}/${SUFFIX_SEGMENT}/:path`,
      missing,
    });
  }

  if (resolved.markdown.negotiation) {
    const accept: RouteHas[] = [{ type: "header", key: "accept", value: ACCEPT_MARKDOWN }];
    if (!homeExcluded) rules.push({ source: "/", has: accept, destination: INTERNAL_ROUTE, missing });
    rules.push({ source: pagePattern, has: accept, destination: `${INTERNAL_ROUTE}/:path`, missing });
  }

  if (resolved.serveMarkdownToBots.length > 0) {
    const ua: RouteHas[] = [
      { type: "header", key: "user-agent", value: `.*(?:${resolved.serveMarkdownToBots.map(escapeRegex).join("|")}).*` },
    ];
    // Also skip RSC/flight requests so client navigations are never turned into markdown.
    const botMissing: RouteHas[] = [...missing, { type: "header", key: "rsc" }];
    if (!homeExcluded) rules.push({ source: "/", has: ua, destination: INTERNAL_ROUTE, missing: botMissing });
    rules.push({ source: pagePattern, has: ua, destination: `${INTERNAL_ROUTE}/:path`, missing: botMissing });
  }
  return rules;
}

/**
 * `Link: <...md>; rel="alternate"; type="text/markdown"` for HTML pages. Next interpolates source params
 * into header values (compileNonPath in resolve-routes), so `:path` is filled in per request. The home
 * page needs its own rule: with no params Next does not interpolate at all.
 * Header sources are not prefixed with basePath in the value, so we add it ourselves.
 */
export function buildLinkHeaders(resolved: ResolvedAgentReadyOptions, basePath = ""): Header[] {
  const la = excludeLookahead(resolved.exclude);
  const signal = contentSignalValue(resolved.contentSignals);
  const md = resolved.markdown;
  const servesMarkdown = md.suffix || md.negotiation;

  // Site-wide relations, the same on every page.
  const shared: string[] = [];
  if (resolved.linkHeader && resolved.llmsTxt) shared.push(`<${basePath}/llms.txt>; rel="describedby"; type="text/plain"`);
  if (resolved.linkHeader && resolved.apiCatalog) shared.push(`<${basePath}${API_CATALOG_PATH}>; rel="api-catalog"`);

  // With the suffix off, the alternate is the page URL itself (reachable through Accept negotiation).
  const alternate = (href: string) => `<${href}>; rel="alternate"; type="text/markdown"`;
  const headersFor = (alt: string | null) => {
    const links = [...(resolved.linkHeader && servesMarkdown && alt ? [alternate(alt)] : []), ...shared];
    const out: { key: string; value: string }[] = [];
    if (links.length) out.push({ key: "Link", value: links.join(", ") });
    if (signal) out.push({ key: "Content-Signal", value: signal });
    return out;
  };

  // next.config headers also apply to rewritten requests, so they would override the markdown response's
  // own Link (rel=canonical). Skip requests that ask for markdown; the handler sets those headers itself.
  const missing: RouteHas[] | undefined = md.negotiation ? [{ type: "header", key: "accept", value: ACCEPT_MARKDOWN }] : undefined;
  const rules: Header[] = [];
  if (!isExcluded("/", resolved.exclude)) {
    const h = headersFor(md.suffix ? `${basePath}/index.md` : `${basePath}/`);
    if (h.length) rules.push({ source: "/", headers: h, ...(missing ? { missing } : {}) });
  }
  const h = headersFor(md.suffix ? `${basePath}/:path.md` : `${basePath}/:path`);
  if (h.length) rules.push({ source: `/:path(${la}(?:.*/)?[^/.]+)`, headers: h, ...(missing ? { missing } : {}) });
  return rules;
}
