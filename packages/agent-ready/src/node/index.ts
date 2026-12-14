/**
 * agent-ready for any Node.js server: Express, Connect, Fastify (via middie), Polka or plain `http`.
 *
 *   import express from "express";
 *   import { agentReady } from "@aayan91/agent-ready/node";
 *
 *   const app = express();
 *   app.use(agentReady({ siteUrl: "https://your-site.com" }));
 *
 * Same features as the Next.js plugin: markdown by Accept header and `.md` URL, llms.txt, robots.txt,
 * sitemap.md, the discovery files and the read-only MCP server. Markdown is converted from the HTML your
 * own routes render: the middleware fetches the page from this server (on 127.0.0.1, never from the
 * Host header) and lets every other request through untouched.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { contentSignalValue, isExcluded, resolveOptions } from "../next/config.js";
import { BASE_PATH_ENV } from "../next/config.js";
import { dispatch } from "../next/markdown-route.js";
import { API_CATALOG_PATH, ARD_PATH, MCP_CARD_PATH, OPENAPI_PATH, SKILLS_INDEX_PATH, skillMdPath } from "../next/resources.js";
import {
  CONFIG_ENV,
  INTERNAL_HEADER,
  INTERNAL_ROUTE,
  MCP_SEGMENT,
  RESOURCE_SEGMENT,
  SUFFIX_SEGMENT,
  type AgentReadyOptions,
  type ProjectFiles,
  type ResolvedAgentReadyOptions,
} from "../next/types.js";

export type { AgentReadyOptions, ProjectFiles } from "../next/types.js";

const PROBED: Record<string, boolean> = { robots: true, llms: true, "llms-full": true, "sitemap-xml": true };

export interface NodeAgentReadyOptions extends AgentReadyOptions {
  /**
   * Where the middleware fetches your HTML pages from. Default: http://127.0.0.1:<the port the request
   * came in on>. Set it when the server listens on HTTPS or behind a socket path.
   */
  internalOrigin?: string;
  /** What your server already serves itself (its own robots.txt, llms.txt or /mcp), so defaults skip it. */
  project?: ProjectFiles;
}

type Next = (err?: unknown) => void;
export type AgentReadyMiddleware = (req: IncomingMessage, res: ServerResponse, next?: Next) => Promise<void>;

/** Maps a public request to the internal route's segments, the way the Next.js rewrites do. Null: not ours. */
export function routeRequest(
  method: string,
  pathname: string,
  headers: { accept?: string | null; userAgent?: string | null; internal?: boolean },
  config: ResolvedAgentReadyOptions,
): string[] | null {
  if (headers.internal) return null;
  if (config.mcp && pathname === config.mcp) return [MCP_SEGMENT];
  if (method !== "GET" && method !== "HEAD") return null;

  const resources: Record<string, string | false> = {
    "/sitemap.md": config.sitemapMd ? "sitemap-md" : false,
    "/robots.txt": config.robots ? "robots" : false,
    "/llms.txt": config.llms ? "llms" : false,
    "/llms-full.txt": config.llms ? "llms-full" : false,
    "/sitemap.xml": config.sitemap === "generate" ? "sitemap-xml" : false,
    [MCP_CARD_PATH]: config.mcp ? "mcp-card" : false,
    [SKILLS_INDEX_PATH]: config.discovery ? "skills" : false,
    [skillMdPath(config)]: config.discovery ? "skill-md" : false,
    [ARD_PATH]: config.discovery ? "ard" : false,
    [API_CATALOG_PATH]: config.apiCatalog ? "api-catalog" : false,
    [OPENAPI_PATH]: config.apiCatalog ? "openapi" : false,
  };
  const kind = resources[pathname];
  if (kind) return [RESOURCE_SEGMENT, kind];
  if (pathname === `${INTERNAL_ROUTE}/.preview`) return [".preview"];

  let path = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  if (config.markdown.suffix && path.endsWith(".md")) {
    const page = path === "/index.md" ? "/" : path.slice(0, -3);
    if (!page || isExcluded(page, config.exclude)) return null;
    const segs = splitSegments(page);
    return segs === null ? null : [SUFFIX_SEGMENT, ...segs];
  }
  const last = path.split("/").pop() ?? "";
  if (last.includes(".") || isExcluded(path, config.exclude)) return null;
  const wantsMarkdown = config.markdown.negotiation && /text\/markdown/i.test(headers.accept ?? "");
  const ua = headers.userAgent ?? "";
  const bot = config.serveMarkdownToBots.some((b) => ua.includes(b));
  if (!wantsMarkdown && !bot) return null;
  path = path || "/";
  return splitSegments(path);
}

function splitSegments(path: string): string[] | null {
  try {
    return path.split("/").filter(Boolean).map((s) => decodeURIComponent(s));
  } catch {
    return null;
  }
}

/** `Link` and `Content-Signal` headers for an HTML page, matching what withAgent adds in Next.js. */
export function pageHeaders(config: ResolvedAgentReadyOptions, pathname: string): Record<string, string> {
  const out: Record<string, string> = {};
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  const last = path.split("/").pop() ?? "";
  if (last.includes(".") || isExcluded(path, config.exclude)) return out;
  const links: string[] = [];
  const md = config.markdown;
  if (config.linkHeader && (md.suffix || md.negotiation)) {
    const href = md.suffix ? (path === "/" ? "/index.md" : `${path}.md`) : path;
    links.push(`<${href}>; rel="alternate"; type="text/markdown"`);
  }
  if (config.linkHeader && config.llmsTxt) links.push(`</llms.txt>; rel="describedby"; type="text/plain"`);
  if (config.linkHeader && config.apiCatalog) links.push(`<${API_CATALOG_PATH}>; rel="api-catalog"`);
  if (links.length) out.Link = links.join(", ");
  const signal = contentSignalValue(config.contentSignals);
  if (signal) out["Content-Signal"] = signal;
  return out;
}

/** Creates the middleware. Call it once at startup: options are checked right away. */
export function agentReady(options: NodeAgentReadyOptions): AgentReadyMiddleware {
  const { internalOrigin, project, ...rest } = options;
  const config = resolveOptions(rest, project ?? {});
  // The shared handlers read their options from these, as in Next.js.
  process.env[CONFIG_ENV] = JSON.stringify(config);
  process.env[BASE_PATH_ENV] = "";

  const explicit = new Set<string>();
  if (rest.robots !== undefined) explicit.add("robots");
  if (rest.llmsTxt !== undefined) explicit.add("llms").add("llms-full");
  if (rest.sitemap !== undefined) explicit.add("sitemap-xml");
  const probes = new Map<string, Promise<boolean>>();
  const appServes = (origin: string, path: string): Promise<boolean> => {
    let p = probes.get(path);
    if (!p) {
      p = fetch(`${origin}${path}`, { headers: { [INTERNAL_HEADER]: "1", accept: "*/*" }, redirect: "manual" })
        .then(async (r) => {
          await r.body?.cancel().catch(() => undefined);
          // An SPA catch-all answers every path with its HTML shell: that is not a robots.txt or sitemap.
          return r.status === 200 && !/text\/html/i.test(r.headers.get("content-type") ?? "");
        })
        .catch(() => false);
      probes.set(path, p);
    }
    return p;
  };

  return async function agentReadyMiddleware(req, res, next) {
    const pass = () => (next ? next() : notHandled(res));
    try {
      const method = (req.method ?? "GET").toUpperCase();
      const url = new URL(req.url ?? "/", "http://internal");
      const segments = routeRequest(method, url.pathname, {
        accept: header(req, "accept"),
        userAgent: header(req, "user-agent"),
        internal: header(req, INTERNAL_HEADER) !== null,
      }, config);

      if (segments === null) {
        if ((method === "GET" || method === "HEAD") && header(req, INTERNAL_HEADER) === null) {
          for (const [k, v] of Object.entries(pageHeaders(config, url.pathname))) if (!res.hasHeader(k)) res.setHeader(k, v);
        }
        return pass();
      }

      const origin = internalOrigin?.replace(/\/+$/, "") ?? `http://127.0.0.1:${req.socket.localPort}`;
      // Root files the app may already serve itself (a static robots.txt, its own sitemap route):
      // unless the options name them explicitly, ask the app once and step aside if it has one.
      if (segments[0] === RESOURCE_SEGMENT && PROBED[segments[1]!] && !explicit.has(segments[1]!)) {
        if (await appServes(origin, url.pathname)) return pass();
      }
      const request = await toRequest(req, `${origin}${url.pathname}${url.search}`);
      const response = await dispatch(request, segments);
      await send(res, response, method === "HEAD");
    } catch (err) {
      if (next) next(err);
      else {
        res.statusCode = 500;
        res.end("agent-ready: internal error\n");
      }
    }
  };
}

function header(req: IncomingMessage, name: string): string | null {
  const v = req.headers[name];
  return v === undefined ? null : Array.isArray(v) ? v.join(", ") : v;
}

function notHandled(res: ServerResponse): void {
  res.statusCode = 404;
  res.end();
}

async function toRequest(req: IncomingMessage, url: string): Promise<Request> {
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) {
    if (v === undefined || k.startsWith(":")) continue;
    headers.set(k, Array.isArray(v) ? v.join(", ") : v);
  }
  const method = req.method ?? "GET";
  if (method === "GET" || method === "HEAD") return new Request(url, { method, headers });
  // A body parser (express.json) may have read the stream already.
  const parsed = (req as IncomingMessage & { body?: unknown }).body;
  let body: string;
  if (parsed !== undefined && parsed !== null && typeof parsed !== "string") body = JSON.stringify(parsed);
  else if (typeof parsed === "string") body = parsed;
  else {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += (chunk as Buffer).length;
      if (size > 1024 * 1024) break;
      chunks.push(chunk as Buffer);
    }
    body = Buffer.concat(chunks).toString("utf8");
  }
  headers.delete("content-length");
  return new Request(url, { method, headers, body });
}

async function send(res: ServerResponse, response: Response, head: boolean): Promise<void> {
  res.statusCode = response.status;
  response.headers.forEach((value, key) => res.setHeader(key, value));
  if (head || response.body === null) {
    res.end();
    return;
  }
  res.end(Buffer.from(await response.arrayBuffer()));
}
