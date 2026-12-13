import { matchesAny } from "../core/index.js";
import { INTERNAL_ROUTE, type AgentReadyOptions, type AiBotStance, type ProjectFiles, type ResolvedAgentReadyOptions } from "./types.js";

/** Paths that never get a markdown version, whatever the user configures. */
export const DEFAULT_EXCLUDE: readonly string[] = ["/api/**", `${INTERNAL_ROUTE}/**`, "/_next/**"];

/**
 * Internal env var holding `nextConfig.basePath` (or ""). Kept out of the JSON in CONFIG_ENV so that the
 * shared ResolvedAgentReadyOptions contract stays unchanged.
 */
export const BASE_PATH_ENV = "AGENT_READY_BASE_PATH";

let warnedLocal = false;

export function resolveOptions(options: AgentReadyOptions, project: ProjectFiles = {}): ResolvedAgentReadyOptions {
  if (!options || typeof options.siteUrl !== "string" || options.siteUrl.trim() === "") {
    throw new Error("agent-ready: withAgent(nextConfig, { siteUrl }) requires an absolute siteUrl.");
  }
  let parsed: URL;
  try {
    parsed = new URL(options.siteUrl.trim());
  } catch {
    throw new Error(`agent-ready: siteUrl must be an absolute URL, got "${options.siteUrl}".`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`agent-ready: siteUrl must use http or https, got "${options.siteUrl}".`);
  }
  const siteUrl = stripTrailingSlash(`${parsed.origin}${parsed.pathname}`);
  if (process.env.NODE_ENV === "production" && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(parsed.hostname) && !warnedLocal) {
    warnedLocal = true;
    console.warn(
      `agent-ready: siteUrl is ${siteUrl} in a production build. Canonical links, llms.txt, robots.txt and the MCP card will point there. Set NEXT_PUBLIC_SITE_URL (or siteUrl) to your public URL.`,
    );
  }
  const exclude = dedupe(
    [...DEFAULT_EXCLUDE, ...(options.exclude ?? []), ...(project.publicMarkdown ?? [])].map(normalizeGlob).filter(Boolean),
  );
  return normalizeResolved({
    ...options,
    siteUrl,
    exclude,
    serveMarkdownToBots: dedupe((options.serveMarkdownToBots ?? []).map((s) => s.trim()).filter(Boolean)),
  }, project);
}

/** Fills defaults for everything but siteUrl/exclude (already normalized by the caller). */
function normalizeResolved(o: AgentReadyOptions & { siteUrl: string; exclude: string[] }, project: ProjectFiles = {}): ResolvedAgentReadyOptions {
  const md = o.markdown ?? {};
  const dir = typeof md.dir === "string" && md.dir.trim() ? md.dir.trim().replace(/^\.\/+/, "").replace(/\/+$/, "") : null;
  if (dir !== null && (dir.startsWith("/") || dir.split("/").includes(".."))) {
    throw new Error(`agent-ready: markdown.dir must be a relative folder inside the project, got "${md.dir}".`);
  }
  let robots: ResolvedAgentReadyOptions["robots"] = null;
  const robotsOn = o.robots === undefined ? !project.robots : o.robots !== false;
  if (robotsOn) {
    const r = typeof o.robots === "object" && o.robots ? o.robots : {};
    const ai = r.aiBots ?? "allow";
    robots = {
      aiBots: typeof ai === "string" ? stance(ai) : Object.fromEntries(Object.entries(ai).map(([k, v]) => [k, stance(v)])),
      disallow: dedupe((r.disallow ?? []).map(normalizeGlob).filter(Boolean)),
    };
  }
  const cs = o.contentSignals === undefined ? { search: true, aiInput: true } : o.contentSignals || null;
  const siteName = (o.siteName ?? "").trim() || new URL(o.siteUrl).host;
  const llmsOpt = o.llmsTxt;
  const llmsOn = llmsOpt !== false;
  const generateLlms = llmsOn && (typeof llmsOpt === "object" || llmsOpt === true || !project.llmsTxt);
  const lo = typeof llmsOpt === "object" && llmsOpt ? llmsOpt : {};
  const llms = generateLlms
    ? {
        title: (lo.title ?? "").trim() || siteName,
        description: (lo.description ?? "").trim() || null,
        routes: Array.isArray(lo.routes) && lo.routes.length ? [...lo.routes] : null,
        fullLimit: typeof lo.fullLimit === "number" && lo.fullLimit >= 0 ? Math.floor(lo.fullLimit) : 50,
      }
    : null;
  if (o.sitemap !== undefined && typeof o.sitemap !== "boolean" && (typeof o.sitemap !== "object" || o.sitemap === null)) {
    throw new Error("agent-ready: sitemap must be true, false or { xml, markdown }.");
  }
  const sitemapOpt = o.sitemap === false ? { xml: false, markdown: false } : typeof o.sitemap === "object" ? o.sitemap : {};
  const mcpOn = o.mcp === undefined ? !project.mcp : o.mcp !== false;
  const mcpPath = mcpOn ? normalizeGlob((typeof o.mcp === "object" && o.mcp?.path) || "/mcp") : null;
  if (mcpPath !== null && (mcpPath === "/" || /[*?:()]/.test(mcpPath))) {
    throw new Error(`agent-ready: mcp.path must be a plain path like "/mcp", got "${mcpPath}".`);
  }
  return {
    siteUrl: o.siteUrl,
    exclude: o.exclude,
    serveMarkdownToBots: o.serveMarkdownToBots ?? [],
    linkHeader: o.linkHeader ?? true,
    markdown: { negotiation: md.negotiation ?? true, suffix: md.suffix ?? true, dir },
    contentSignals: cs && (cs.search !== undefined || cs.aiInput !== undefined || cs.aiTrain !== undefined) ? { ...cs } : null,
    robots,
    discovery: o.discovery ?? true,
    apiCatalog: o.apiCatalog ?? true,
    llmsTxt: llmsOn,
    llms,
    mcp: mcpPath,
    sitemap: project.sitemap ? "own" : sitemapOpt.xml === false ? "off" : "generate",
    sitemapMd: sitemapOpt.markdown !== false,
    siteName,
    cacheTtl: typeof o.cacheTtl === "number" && Number.isFinite(o.cacheTtl) && o.cacheTtl >= 0 ? Math.floor(o.cacheTtl) : 60,
    preview: typeof o.preview === "boolean" ? o.preview : null,
    internalOrigin: typeof o.internalOrigin === "string" && o.internalOrigin.trim() ? new URL(o.internalOrigin.trim()).origin : null,
  };
}

function stance(v: unknown): AiBotStance {
  if (v === "allow" || v === "disallow") return v;
  throw new Error(`agent-ready: robots.aiBots values must be "allow" or "disallow", got "${String(v)}".`);
}

/**
 * Reads the options withAgent() stored in nextConfig.env. `process.env.AGENT_READY_CONFIG` must stay a
 * literal member access: Next inlines nextConfig.env at build time with a define plugin, which only
 * replaces the literal expression (not process.env[CONFIG_ENV]).
 * Falls back to the request origin and default excludes when withAgent() was not used.
 */
export function readRuntimeConfig(requestUrl: string): ResolvedAgentReadyOptions {
  const raw = process.env.AGENT_READY_CONFIG;
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as Partial<ResolvedAgentReadyOptions>;
      if (parsed && typeof parsed.siteUrl === "string") {
        const base = defaultsFor(stripTrailingSlash(parsed.siteUrl));
        return {
          ...base,
          ...parsed,
          siteUrl: base.siteUrl,
          exclude: dedupe([...DEFAULT_EXCLUDE, ...(Array.isArray(parsed.exclude) ? parsed.exclude : [])]),
          serveMarkdownToBots: Array.isArray(parsed.serveMarkdownToBots) ? parsed.serveMarkdownToBots : [],
          markdown: { ...base.markdown, ...(parsed.markdown ?? {}) },
        };
      }
    } catch {
      // fall through to defaults
    }
  }
  return defaultsFor(new URL(requestUrl).origin);
}

function defaultsFor(siteUrl: string): ResolvedAgentReadyOptions {
  return normalizeResolved({ siteUrl, exclude: [...DEFAULT_EXCLUDE] });
}

/** "search=yes, ai-input=yes, ai-train=no" or null when no signal is configured. */
export function contentSignalValue(cs: ResolvedAgentReadyOptions["contentSignals"]): string | null {
  if (!cs) return null;
  const parts: string[] = [];
  const yn = (b: boolean) => (b ? "yes" : "no");
  if (cs.search !== undefined) parts.push(`search=${yn(cs.search)}`);
  if (cs.aiInput !== undefined) parts.push(`ai-input=${yn(cs.aiInput)}`);
  if (cs.aiTrain !== undefined) parts.push(`ai-train=${yn(cs.aiTrain)}`);
  return parts.length ? parts.join(", ") : null;
}

/** basePath from next.config (inlined at build time like CONFIG_ENV). */
export function readBasePath(): string {
  const raw = process.env.AGENT_READY_BASE_PATH;
  return raw && raw !== "/" ? stripTrailingSlash(raw) : "";
}

/** True when a page path must not get a markdown version (user globs, defaults, core matchesAny). */
export function isExcluded(pathname: string, exclude: readonly string[]): boolean {
  const path = pathname === "" ? "/" : pathname;
  if (exclude.some((glob) => globToRegExp(glob).test(path))) return true;
  try {
    return matchesAny(path, [...exclude]);
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------------------------
// Glob -> regex. "*" = one path segment (or part of one), "**" = any number of segments (incl. 0).
// "/dashboard/**" therefore matches "/dashboard" itself as well as everything below it.
// ---------------------------------------------------------------------------------------------

export function normalizeGlob(glob: string): string {
  let g = glob.trim();
  if (!g) return "";
  if (!g.startsWith("/")) g = `/${g}`;
  if (g.length > 1) g = g.replace(/\/+$/, "");
  return g;
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function segmentRegex(seg: string): string {
  return seg.split("*").map(escapeRegex).join("[^/]*");
}

/** Regex body matching the full path (with its leading "/"), no anchors, no capturing groups. */
function globFullBody(glob: string): string {
  const g = normalizeGlob(glob);
  if (g === "/") return "";
  return g
    .slice(1)
    .split("/")
    .map((seg) => (seg === "**" ? "(?:/[^/]+)*" : `/${segmentRegex(seg)}`))
    .join("");
}

/** Regex body matching the path WITHOUT its leading "/" (as seen inside a `/:path(...)` source). */
function globTailBody(glob: string): string {
  const g = normalizeGlob(glob);
  if (g === "/") return "";
  const segs = g.slice(1).split("/");
  const [first, ...rest] = segs;
  const head = first === "**" ? "(?:[^/]+(?:/[^/]+)*)?" : segmentRegex(first ?? "");
  return head + rest.map((seg) => (seg === "**" ? "(?:/[^/]+)*" : `/${segmentRegex(seg)}`)).join("");
}

export function globToRegExp(glob: string): RegExp {
  return new RegExp(`^${globFullBody(glob)}/?$`, "i");
}

/**
 * Negative lookahead placed at the start of a `/:path(...)` param pattern so that excluded paths are
 * never rewritten. Tolerates a trailing ".md" (for the suffix rule) and a trailing slash.
 * Only non-capturing groups are emitted: path-to-regexp rejects capturing groups inside a param.
 */
export function excludeLookahead(exclude: readonly string[]): string {
  const alts = dedupe(exclude.map(normalizeGlob).filter((g) => g && g !== "/").map(globTailBody));
  if (alts.length === 0) return "";
  return `(?!(?:${alts.join("|")})(?:\\.md)?/?$)`;
}

// ---------------------------------------------------------------------------------------------

export function stripTrailingSlash(s: string): string {
  return s.length > 1 ? s.replace(/\/+$/, "") : s;
}

function dedupe<T>(items: T[]): T[] {
  return [...new Set(items)];
}

/**
 * Query flag appended to the destination of the `.md` suffix rewrite so the handler knows markdown was
 * requested explicitly (and ignores the Accept header). Best effort: the handler also works without it.
 */
export const MD_SUFFIX_FLAG = "agent-ready-md";

/** Cache headers shared by markdown and llms responses. */
export const CACHE_CONTROL = "public, s-maxage=3600, stale-while-revalidate=86400";
export const FETCH_TIMEOUT_MS = 10_000;
