/** Options passed to withAgent(nextConfig, options). Shared contract: do not change without the lead. */
export interface AgentReadyOptions {
  /** Absolute public URL of the site, no trailing slash. Used for absolute links, canonical and llms.txt. */
  siteUrl: string;
  /** Glob patterns (e.g. "/dashboard/**", "/api/**") that never get a markdown version. */
  exclude?: string[];
  /** Opt-in: user agents (substring match) that get markdown without asking. Off by default (no cloaking). */
  serveMarkdownToBots?: string[];
  /** Add a Link: rel="alternate" type="text/markdown" header to HTML responses. Default true. */
  linkHeader?: boolean;
  /**
   * Markdown twins ("dual pages"). Each way of reaching them can be switched off, and any page can use a
   * hand-written markdown file instead of the auto-converted one.
   */
  markdown?: {
    /** `Accept: text/markdown` on the normal URL returns markdown. Default true. */
    negotiation?: boolean;
    /** `/page.md` (and `/index.md` for the home page) returns markdown. Default true. */
    suffix?: boolean;
    /**
     * Folder (relative to the project root) of hand-written markdown that replaces the converted version:
     * `<dir>/index.md` for "/", `<dir>/pricing.md` for "/pricing", `<dir>/blog/post.md` for "/blog/post".
     * Pages without a file keep the auto-converted markdown. Off by default.
     */
    dir?: string;
  };
  /**
   * Content Signals (https://contentsignals.org): your choice for how AI may use your content.
   * Sent as a `Content-Signal` response header and, with `robots`, as a robots.txt directive.
   */
  contentSignals?: { search?: boolean; aiInput?: boolean; aiTrain?: boolean };
  /**
   * Serve /robots.txt with explicit rules for AI crawlers and the Content-Signal directive.
   * When set, this replaces app/robots.ts (remove it). Off by default.
   */
  robots?: {
    /** Stance for known AI crawlers and agents: one value for all, or per bot name. Default "allow". */
    aiBots?: "allow" | "disallow" | Record<string, "allow" | "disallow">;
    /** Paths disallowed for every user agent, e.g. ["/dashboard"]. */
    disallow?: string[];
  };
  /**
   * Agent discovery files served from /.well-known: an Agent Skills index with a generated skill that
   * explains how to read this site, and an ARD catalog of the site's agent resources. Default true.
   */
  discovery?: boolean;
  /**
   * Publish an RFC 9727 API catalog at /.well-known/api-catalog (+ an OpenAPI description of the
   * read-only markdown endpoints, and a `Link: rel="api-catalog"` header). Off by default.
   */
  apiCatalog?: boolean;
  /** You serve /llms.txt (as `agent-ready init` sets up): adds `Link: </llms.txt>; rel="describedby"`. Default true. */
  llmsTxt?: boolean;
  /** Name used in the generated skill and catalog. Defaults to the siteUrl host. */
  siteName?: string;
  /**
   * Seconds generated markdown and text files stay in this server's memory. Repeat requests skip the
   * page fetch and conversion. 0 turns it off. Default 60. (CDN caching uses s-maxage on top of this.)
   */
  cacheTtl?: number;
  /**
   * The preview page at /agent-ready/.preview: every page's HTML and markdown side by side.
   * Default: on in development, off in production.
   */
  preview?: boolean;
}

export type AiBotStance = "allow" | "disallow";

/** Fully resolved options, as read back at runtime by route handlers. */
export interface ResolvedAgentReadyOptions {
  siteUrl: string;
  exclude: string[];
  serveMarkdownToBots: string[];
  linkHeader: boolean;
  markdown: { negotiation: boolean; suffix: boolean; dir: string | null };
  contentSignals: { search?: boolean; aiInput?: boolean; aiTrain?: boolean } | null;
  robots: { aiBots: AiBotStance | Record<string, AiBotStance>; disallow: string[] } | null;
  discovery: boolean;
  apiCatalog: boolean;
  llmsTxt: boolean;
  siteName: string;
  cacheTtl: number;
  preview: boolean | null;
}

/** Internal route the rewrites point to. App Router folder: app/agent-ready/[[...path]]/route.ts
 *  (NOT "__agent": folders starting with "_" are private in the App Router and never route). */
export const INTERNAL_ROUTE = "/agent-ready";
/** Header set on the handler's own same-origin HTML fetch so rewrites never loop. */
export const INTERNAL_HEADER = "x-agent-ready-internal";
/** Env var withAgent() writes (JSON of ResolvedAgentReadyOptions) via nextConfig.env, read by handlers. */
export const CONFIG_ENV = "AGENT_READY_CONFIG";
/**
 * First path segment after INTERNAL_ROUTE that marks a rewrite: `/agent-ready/.resource/<kind>` serves a
 * generated resource, `/agent-ready/.md/<page>` is an explicit `.md` request. Path segments (not query
 * flags) because Next.js does not pass a rewrite destination's query to app route handlers.
 * Real page paths never produce them: the Accept rules only match paths without dotted segments at the end,
 * and a request that does reach them only gets public, generated content.
 */
export const RESOURCE_SEGMENT = ".resource";
export const SUFFIX_SEGMENT = ".md";
