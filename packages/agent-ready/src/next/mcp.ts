/**
 * A read-only MCP server (Streamable HTTP, stateless JSON responses) over the site's public pages.
 * Tools: list_pages, search_pages, read_page. It exposes nothing the website itself doesn't already show:
 * the same pages, through the same exclusions, as the markdown versions.
 * Spec: https://modelcontextprotocol.io/specification/2025-06-18/basic/transports#streamable-http
 */
import { isExcluded } from "./config.js";
import { mapLimit } from "./http.js";
import { resolvePaths, type Ctx } from "./llms.js";
import { pagePathFromParams } from "./markdown-route.js";
import { canonicalUrl, renderPage } from "./render.js";
import { markdownUrl } from "./resources.js";
import type { ResolvedAgentReadyOptions } from "./types.js";

export const MCP_PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"] as const;
const LATEST = MCP_PROTOCOL_VERSIONS[0];
const SERVER_VERSION = "1.0.0";
const MAX_BODY = 1024 * 1024;
const MAX_SEARCH_PAGES = 100;

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
  "Access-Control-Allow-Headers": "content-type, accept, mcp-protocol-version, mcp-session-id, authorization",
  "Access-Control-Expose-Headers": "mcp-session-id",
};

export function mcpOptions(): Response {
  return new Response(null, { status: 204, headers: { ...CORS, Allow: "POST, GET, OPTIONS" } });
}

export function mcpUrl(config: ResolvedAgentReadyOptions): string | null {
  return config.mcp ? `${config.siteUrl}${config.mcp}` : null;
}

export function serverName(config: ResolvedAgentReadyOptions): string {
  return `${new URL(config.siteUrl).host.replace(/:/g, "-")}-content`;
}

export function mcpTools(config: ResolvedAgentReadyOptions) {
  const ro = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
  return [
    {
      name: "list_pages",
      title: "List pages",
      description: `List the public pages of ${config.siteName} with their URLs.`,
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      annotations: ro,
    },
    {
      name: "search_pages",
      title: "Search pages",
      description: `Full-text search across the pages of ${config.siteName}. Returns the best matches with a snippet.`,
      inputSchema: {
        type: "object",
        properties: {
          query: { type: "string", description: "Words to look for." },
          limit: { type: "integer", minimum: 1, maximum: 20, description: "Maximum results (default 5)." },
        },
        required: ["query"],
        additionalProperties: false,
      },
      annotations: ro,
    },
    {
      name: "read_page",
      title: "Read page",
      description: `Read one page of ${config.siteName} as clean markdown.`,
      inputSchema: {
        type: "object",
        properties: { path: { type: "string", description: 'Page path like "/pricing", or a full URL on this site.' } },
        required: ["path"],
        additionalProperties: false,
      },
      annotations: ro,
    },
  ];
}

/** MCP server card (SEP-1649), served at /.well-known/mcp/server-card.json. */
export function buildServerCard(config: ResolvedAgentReadyOptions) {
  return {
    $schema: "https://static.modelcontextprotocol.io/schemas/mcp-server-card/v1.json",
    version: "1.0",
    protocolVersion: "2025-06-18",
    serverInfo: { name: serverName(config), title: `${config.siteName} content`, version: SERVER_VERSION },
    description: `Read-only access to the public pages of ${config.siteName}: list, search and read them as markdown.`,
    websiteUrl: `${config.siteUrl}/`,
    transport: { type: "streamable-http", url: mcpUrl(config) },
    capabilities: { tools: { listChanged: false } },
    authentication: { required: false, schemes: [] },
    tools: mcpTools(config).map(({ name, title, description, inputSchema, annotations }) => ({ name, title, description, inputSchema, annotations })),
  };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...CORS } });
}

const rpcError = (id: JsonRpcRequest["id"], code: number, message: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
const rpcResult = (id: JsonRpcRequest["id"], result: unknown) => ({ jsonrpc: "2.0", id, result });
const text = (t: string, isError = false) => ({ content: [{ type: "text", text: t }], ...(isError ? { isError: true } : {}) });

export async function serveMcp(request: Request, ctx: Ctx): Promise<Response> {
  if (request.method === "OPTIONS") return mcpOptions();
  if (request.method !== "POST") {
    // No server-initiated stream: the spec allows 405 for GET.
    return new Response("This MCP endpoint speaks Streamable HTTP: POST JSON-RPC messages to it.\n", {
      status: 405,
      headers: { Allow: "POST, OPTIONS", "Content-Type": "text/plain; charset=utf-8", ...CORS },
    });
  }
  const length = Number(request.headers.get("content-length") ?? 0);
  if (length > MAX_BODY) return json(rpcError(null, -32600, "Request too large"), 413);
  let raw: string;
  try {
    raw = await request.text();
  } catch {
    return json(rpcError(null, -32700, "Could not read the request body"), 400);
  }
  if (raw.length > MAX_BODY) return json(rpcError(null, -32600, "Request too large"), 413);
  let msg: unknown;
  try {
    msg = JSON.parse(raw);
  } catch {
    return json(rpcError(null, -32700, "Parse error"), 400);
  }
  // JSON-RPC batches were removed from MCP in 2025-06-18; refusing them also bounds the work per request.
  if (Array.isArray(msg)) return json(rpcError(null, -32600, "Batch requests are not supported"), 400);
  const res = await handle(msg as JsonRpcRequest, ctx);
  return res === null ? new Response(null, { status: 202, headers: CORS }) : json(res);
}

async function handle(msg: JsonRpcRequest, ctx: Ctx): Promise<unknown | null> {
  if (!msg || typeof msg !== "object" || typeof msg.method !== "string") {
    // Responses from the client (to requests we never send) and junk: nothing to answer.
    return msg && typeof msg === "object" && "id" in msg && !("result" in msg || "error" in msg) ? rpcError(msg.id, -32600, "Invalid request") : null;
  }
  const isNotification = msg.id === undefined;
  if (isNotification) return null;
  const { config } = ctx;
  switch (msg.method) {
    case "initialize": {
      const asked = String(msg.params?.protocolVersion ?? "");
      const protocolVersion = (MCP_PROTOCOL_VERSIONS as readonly string[]).includes(asked) ? asked : LATEST;
      return rpcResult(msg.id, {
        protocolVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: serverName(config), title: `${config.siteName} content`, version: SERVER_VERSION },
        instructions: `Read-only access to ${config.siteName}. Use search_pages to find pages, then read_page to read one as markdown.`,
      });
    }
    case "server/discover":
      // Draft (2026-07-28 RC) stateless discovery: what initialize would tell, without a session.
      return rpcResult(msg.id, {
        supportedVersions: [...MCP_PROTOCOL_VERSIONS],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: serverName(config), title: `${config.siteName} content`, version: SERVER_VERSION },
        instructions: `Read-only access to ${config.siteName}. Use search_pages to find pages, then read_page to read one as markdown.`,
      });
    case "ping":
      return rpcResult(msg.id, {});
    case "tools/list":
      return rpcResult(msg.id, { tools: mcpTools(config) });
    case "tools/call": {
      const name = String(msg.params?.name ?? "");
      const args = (msg.params?.arguments ?? {}) as Record<string, unknown>;
      if (!mcpTools(config).some((t) => t.name === name)) return rpcError(msg.id, -32602, `Unknown tool: ${name}`);
      try {
        return rpcResult(msg.id, await callTool(name, args, ctx));
      } catch (err) {
        return rpcResult(msg.id, text(`Error: ${err instanceof Error ? err.message : String(err)}`, true));
      }
    }
    case "resources/list":
      return rpcResult(msg.id, { resources: [] });
    case "prompts/list":
      return rpcResult(msg.id, { prompts: [] });
    default:
      return rpcError(msg.id, -32601, `Method not found: ${msg.method}`);
  }
}

/** Accepts "/pricing", "pricing", "/pricing.md" or a full URL on the site; returns a safe page path. */
export function toPagePath(input: string, ctx: Ctx): string | null {
  let raw = input.trim();
  if (!raw) return null;
  if (/^https?:\/\//i.test(raw)) {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      return null;
    }
    const site = new URL(ctx.config.siteUrl);
    if (url.host !== site.host && url.host !== new URL(ctx.origin).host) return null;
    raw = url.pathname;
    const prefix = site.pathname.replace(/\/+$/, "");
    if (prefix && (raw === prefix || raw.startsWith(`${prefix}/`))) raw = raw.slice(prefix.length) || "/";
  }
  raw = raw.split(/[?#]/)[0] ?? "";
  if (raw.endsWith("/index.md")) raw = raw.slice(0, -"index.md".length);
  else if (raw.endsWith(".md")) raw = raw.slice(0, -3);
  const segments = raw.split("/").filter(Boolean);
  const path = pagePathFromParams(segments.length ? segments : undefined);
  if (path === null || isExcluded(path, ctx.config.exclude)) return null;
  return path;
}

async function readMarkdown(ctx: Ctx, path: string): Promise<string | null> {
  const rendered = await renderPage(ctx, path);
  return typeof rendered === "string" ? null : rendered.entry.body;
}

function titleOf(markdown: string, fallback: string): string {
  return /^title:\s*"?(.*?)"?\s*$/m.exec(markdown)?.[1] ?? /^#\s+(.+)$/m.exec(markdown)?.[1] ?? fallback;
}

async function callTool(name: string, args: Record<string, unknown>, ctx: Ctx) {
  const { config } = ctx;
  if (name === "list_pages") {
    const paths = await resolvePaths(ctx, config.llms?.routes ?? undefined);
    const lines = paths.slice(0, 500).map((p) => `- ${canonicalUrl(ctx, p)} (markdown: ${markdownUrl(config, p)})`);
    return text(`${paths.length} page${paths.length === 1 ? "" : "s"} on ${config.siteName}:\n\n${lines.join("\n")}`);
  }
  if (name === "read_page") {
    if (typeof args.path !== "string") return text("`path` must be a string.", true);
    const path = toPagePath(args.path, ctx);
    if (path === null) return text(`"${args.path}" is not a public page on ${config.siteName}.`, true);
    // Only pages the site lists publicly (sitemap or llmsTxt.routes, plus the home page). The server
    // fetches pages from itself, so path rules in a proxy in front of it would not apply here.
    const listed = new Set(["/", ...(await resolvePaths(ctx, config.llms?.routes ?? undefined))]);
    if (!listed.has(path)) return text(`${path} is not in the sitemap of ${config.siteName}. Use list_pages or search_pages to find pages.`, true);
    const md = await readMarkdown(ctx, path);
    return md === null ? text(`No page at ${path}.`, true) : text(md);
  }
  // search_pages
  const query = typeof args.query === "string" ? args.query.trim() : "";
  if (!query) return text("`query` must be a non-empty string.", true);
  const limit = Math.min(20, Math.max(1, Math.floor(Number(args.limit ?? 5)) || 5));
  const terms = [...new Set(query.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((t) => t.length > 1))];
  if (terms.length === 0) return text("`query` has no searchable words.", true);
  const paths = (await resolvePaths(ctx, config.llms?.routes ?? undefined)).slice(0, MAX_SEARCH_PAGES);
  const docs = await mapLimit(paths, 5, async (path) => ({ path, md: await readMarkdown(ctx, path) }));
  const hits: { path: string; title: string; score: number; snippet: string }[] = [];
  for (const { path, md } of docs) {
    if (!md) continue;
    const body = md.replace(/^---\n[\s\S]*?\n---\n/, "");
    const title = titleOf(md, path);
    const lowerBody = body.toLowerCase();
    const lowerTitle = title.toLowerCase();
    let score = 0;
    let first = -1;
    for (const t of terms) {
      const count = lowerBody.split(t).length - 1;
      if (count === 0 && !lowerTitle.includes(t)) continue;
      score += Math.min(count, 10) + (lowerTitle.includes(t) ? 5 : 0) + (path.toLowerCase().includes(t) ? 2 : 0);
      const at = lowerBody.indexOf(t);
      if (at >= 0 && (first < 0 || at < first)) first = at;
    }
    if (score === 0) continue;
    const start = Math.max(0, first - 80);
    const snippet = body.slice(start, start + 240).replace(/\s+/g, " ").trim();
    hits.push({ path, title, score, snippet });
  }
  hits.sort((a, b) => b.score - a.score);
  const top = hits.slice(0, limit);
  if (top.length === 0) return text(`No pages on ${config.siteName} match "${query}".`);
  const out = top.map((h, i) => `${i + 1}. ${h.title}\n   ${canonicalUrl(ctx, h.path)}\n   ${ellipsis(h.snippet)}`);
  return text(`${top.length} result${top.length === 1 ? "" : "s"} for "${query}" (read one with read_page):\n\n${out.join("\n\n")}`);
}

function ellipsis(s: string): string {
  return s.length >= 240 ? `…${s}…` : s;
}
