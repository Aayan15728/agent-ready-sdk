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
   * Sent as a `Content-Signal` response header and as a robots.txt directive.
   * Default `{ search: true, aiInput: true }` (ai-train is left unstated until you choose). `false` sends none.
   */
  contentSignals?: false | { search?: boolean; aiInput?: boolean; aiTrain?: boolean };
  /**
   * Serve /robots.txt with explicit rules for AI crawlers and the Content-Signal directive.
   * Default: on, unless the project has its own robots file (app/robots.ts or public/robots.txt).
   * `false` turns it off; `true` forces it on.
   */
  robots?:
    | boolean
    | {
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
   * read-only markdown endpoints, and a `Link: rel="api-catalog"` header). Default true.
   */
  apiCatalog?: boolean;
  /**
   * /llms.txt and /llms-full.txt, generated from your sitemap. Default: on, unless the project already has
   * its own (app/llms.txt or public/llms.txt), which is then linked instead. `false` turns both off.
   */
  llmsTxt?:
    | boolean
    | {
        /** H1 of llms.txt. Defaults to siteName. */
        title?: string;
        /** One-line summary. Defaults to the home page's meta description. */
        description?: string;
        /** Pages to list ("/pricing" or absolute URLs). Defaults to the URLs in /sitemap.xml. */
        routes?: string[];
        /** Maximum pages inlined in llms-full.txt. Default 50. */
        fullLimit?: number;
      };
  /**
   * A read-only MCP server (Streamable HTTP) so agents can list, search and read your pages as tools,
   * plus its server card at /.well-known/mcp/server-card.json. Default: on at "/mcp", unless the project
   * already has an /mcp route. `false` turns it off.
   */
  mcp?: boolean | { path?: string };
  /**
   * Agent-friendly sitemaps. Default: both on.
   * - `xml`: serve /sitemap.xml, built by following your pages' links, when the project has no sitemap of
   *   its own (app/sitemap.ts, public/sitemap.xml). Your own sitemap is always kept.
   * - `markdown`: serve /sitemap.md, every page grouped by section and linked to its markdown version.
   * `false` turns both off. Either way llms.txt and the MCP server still find pages (sitemap, then links).
   */
  sitemap?: boolean | { xml?: boolean; markdown?: boolean };
  /** Name used in the generated skill and catalog. Defaults to the siteUrl host. */
  siteName?: string;
  /**
   * Seconds generated markdown and text files stay in this server's memory. Repeat requests skip the
   * page fetch and conversion. 0 turns it off. Default 60. (CDN caching uses s-maxage on top of this.)
   */
  cacheTtl?: number;
  /**
   * Where the server fetches its own HTML pages from. Default: the request's origin, with https on
   * localhost turned into http (TLS proxies in front of `next start`). Also settable with the
   * AGENT_READY_INTERNAL_ORIGIN env var, e.g. "http://127.0.0.1:3000".
   */
  internalOrigin?: string;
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
  /** /llms.txt exists (ours or the project's): advertised in Link headers and discovery files. */
  llmsTxt: boolean;
  /** Settings when agent-ready generates llms.txt itself; null when the project serves its own or it is off. */
  llms: { title: string; description: string | null; routes: string[] | null; fullLimit: number } | null;
  /** Path of the read-only MCP endpoint, or null when off. */
  mcp: string | null;
  /** "generate": agent-ready serves /sitemap.xml; "own": the project does; "off": neither is assumed. */
  sitemap: "generate" | "own" | "off";
  /** Serve /sitemap.md. */
  sitemapMd: boolean;
  siteName: string;
  cacheTtl: number;
  preview: boolean | null;
  internalOrigin: string | null;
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
/** `/agent-ready/.mcp`: the MCP endpoint. */
export const MCP_SEGMENT = ".mcp";

/** What the project already provides, so defaults never shadow its own files (found by withAgent). */
export interface ProjectFiles {
  robots?: boolean;
  llmsTxt?: boolean;
  mcp?: boolean;
  sitemap?: boolean;
  /** Page paths of markdown files in public/ ("/readme" for public/readme.md). */
  publicMarkdown?: string[];
}
