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
}

/** Fully resolved options, as read back at runtime by route handlers. */
export interface ResolvedAgentReadyOptions extends Required<Omit<AgentReadyOptions, "serveMarkdownToBots">> {
  serveMarkdownToBots: string[];
}

/** Internal route the rewrites point to. App Router folder: app/agent-ready/[[...path]]/route.ts
 *  (NOT "__agent": folders starting with "_" are private in the App Router and never route). */
export const INTERNAL_ROUTE = "/agent-ready";
/** Header set on the handler's own same-origin HTML fetch so rewrites never loop. */
export const INTERNAL_HEADER = "x-agent-ready-internal";
/** Env var withAgent() writes (JSON of ResolvedAgentReadyOptions) via nextConfig.env, read by handlers. */
export const CONFIG_ENV = "AGENT_READY_CONFIG";
