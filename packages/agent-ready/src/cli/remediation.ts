import { existsSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import type { CheckId } from "./score.js";

/**
 * What to do about each failed check: why it matters, where in *this* project the fix goes, and how
 * (with a snippet). `check` looks at the project in --cwd (default: the current directory) so it can
 * name real files — app/layout.tsx, public/robots.txt, server.ts — instead of generic advice.
 */

export type Stack = "next" | "node" | "other";

export interface Project {
  /** Project directory, or null when --cwd holds no package.json (checking someone else's site). */
  root: string | null;
  stack: Stack;
  /** agent-ready is a dependency or already wired into next.config. */
  installed: boolean;
  /** withAgent() is in next.config (Next.js) or agentReady() in the server (Node). */
  wired: boolean;
  nextConfig: string | null;
  /** "app" or "src/app" (Next.js App Router). */
  appDir: string | null;
  layout: string | null;
  robots: string | null;
  sitemap: string | null;
  llms: string | null;
  notFound: string | null;
  /** Node server entry (server.ts, index.js, …), best guess. */
  server: string | null;
}

const NODE_FRAMEWORKS = ["express", "connect", "fastify", "koa", "hono", "polka", "restify"];

function first(root: string, candidates: string[]): string | null {
  for (const c of candidates) if (existsSync(join(root, c))) return c;
  return null;
}

const ext = (base: string, exts = ["tsx", "ts", "jsx", "js", "mjs"]) => exts.map((e) => `${base}.${e}`);

/** Reads what the project in `cwd` is built with. Never throws. */
export function detectProject(cwd: string): Project {
  const none: Project = {
    root: null,
    stack: "other",
    installed: false,
    wired: false,
    nextConfig: null,
    appDir: null,
    layout: null,
    robots: null,
    sitemap: null,
    llms: null,
    notFound: null,
    server: null,
  };
  let pkg: { dependencies?: Record<string, string>; devDependencies?: Record<string, string>; main?: string; scripts?: Record<string, string> };
  try {
    pkg = JSON.parse(readFileSync(join(cwd, "package.json"), "utf8")) as typeof pkg;
  } catch {
    return none;
  }
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  const installed = "@aayan91/agent-ready" in deps || "agent-ready" in deps;
  if ("next" in deps) {
    const nextConfig = first(cwd, ext("next.config", ["ts", "mjs", "js", "cjs", "mts"]));
    const appDir = first(cwd, ["app", "src/app"]);
    let wired = false;
    if (nextConfig) {
      try {
        wired = /\bwithAgent\s*\(/.test(readFileSync(join(cwd, nextConfig), "utf8"));
      } catch {
        /* unreadable config */
      }
    }
    const inApp = (names: string[]) => (appDir ? first(cwd, names.map((n) => `${appDir}/${n}`)) : null);
    return {
      root: cwd,
      stack: "next",
      installed: installed || wired,
      wired,
      nextConfig,
      appDir,
      layout: inApp(ext("layout")),
      robots: first(cwd, ["public/robots.txt"]) ?? inApp([...ext("robots", ["ts", "js"]), "robots.txt"]),
      sitemap: first(cwd, ["public/sitemap.xml"]) ?? inApp([...ext("sitemap", ["ts", "js"]), "sitemap.xml"]),
      llms: first(cwd, ["public/llms.txt"]) ?? inApp(["llms.txt/route.ts", "llms.txt/route.js"]),
      notFound: inApp(ext("not-found")),
      server: null,
    };
  }
  if (NODE_FRAMEWORKS.some((f) => f in deps)) {
    const candidates = [pkg.main, "server.ts", "server.js", "src/server.ts", "src/server.js", "app.ts", "app.js", "src/app.ts", "src/app.js", "index.ts", "index.js", "src/index.ts", "src/index.js"].filter(
      (x): x is string => typeof x === "string",
    );
    const server = first(cwd, candidates);
    let wired = false;
    if (server) {
      try {
        wired = /\bagentReady\s*\(/.test(readFileSync(join(cwd, server), "utf8"));
      } catch {
        /* ignore */
      }
    }
    return {
      ...none,
      root: cwd,
      stack: "node",
      installed,
      wired,
      server,
      robots: first(cwd, ["public/robots.txt", "static/robots.txt"]),
      sitemap: first(cwd, ["public/sitemap.xml", "static/sitemap.xml"]),
      llms: first(cwd, ["public/llms.txt", "static/llms.txt"]),
    };
  }
  return { ...none, root: cwd };
}

export interface Remedy {
  /** Why agents (and scanners) care. */
  why: string;
  /** Files to change in this project (relative paths), or a description of where. */
  where: string[];
  /** What to do, often with a snippet. Multi-line. */
  how: string;
  /** Rough time to fix by hand. */
  effort: string;
  /** `npx @aayan91/agent-ready init` fixes it in this project. */
  autoFix: boolean;
}

const INIT = "npx @aayan91/agent-ready init";

function routeFile(p: Project): string {
  return `${p.appDir ?? "app"}/agent-ready/[[...path]]/route.ts`;
}

function nextConfigFile(p: Project): string {
  return p.nextConfig ?? "next.config.ts";
}

function serverFile(p: Project): string {
  return p.server ?? "your server entry (server.ts)";
}

const NODE_SNIPPET = `import { agentReady } from "@aayan91/agent-ready/node";
app.use(agentReady({ siteUrl: "https://example.com", siteName: "Example" }));  // before your routes`;

/**
 * The fix for one check. `detail` is what the check saw; `data` its raw data. When agent-ready is
 * already wired in this project but the live site still fails, the likely cause is deployment, and
 * the remedy says so first.
 */
export function remedyFor(id: CheckId, p: Project, data: Record<string, unknown> = {}): Remedy {
  const next = p.stack === "next";
  const node = p.stack === "node";
  const sdkFixes = next || node;
  const r = remedy(id, p, data, next, node, sdkFixes);
  // `init` can't fix what it already set up.
  return p.wired ? { ...r, autoFix: false } : r;
}

/** Checks that agent-ready makes pass by itself once it is deployed. */
export const SDK_CHECKS: CheckId[] = ["markdown-accept", "markdown-suffix", "llms-txt", "markdown-link", "markdown-headers", "agent-skills", "mcp", "content-signal"];

function remedy(id: CheckId, p: Project, data: Record<string, unknown>, next: boolean, node: boolean, sdkFixes: boolean): Remedy {
  // Already wired in this project: re-running init changes nothing, so point at the option instead.
  const setup = (opt?: string) =>
    p.wired
      ? opt ?? "agent-ready handles this once the code is deployed."
      : next
        ? `Run \`${INIT}\` (wraps ${nextConfigFile(p)} in withAgent() and adds ${routeFile(p)}).`
        : node
          ? `Add the middleware:\n${NODE_SNIPPET}`
          : "";
  const sdkWhere = next ? [nextConfigFile(p), routeFile(p)] : node ? [serverFile(p)] : [];

  switch (id) {
    case "markdown-accept":
      return {
        why: "Coding agents and AI fetchers ask for `Accept: text/markdown` first. Markdown is a fraction of the tokens of HTML, keeps the content and drops the chrome; Cloudflare's agent-readiness scan tests exactly this.",
        where: sdkWhere.length ? sdkWhere : ["your web server or CDN"],
        how: sdkFixes
          ? setup("Check `markdown.negotiation` is not false, and that this path is not in `exclude`.")
          : "When a request's Accept header prefers text/markdown, answer with a markdown version of the page, `Content-Type: text/markdown; charset=utf-8` and `Vary: Accept`. On Cloudflare you can turn on Markdown for Agents for the zone.",
        effort: sdkFixes ? "2 min" : "1 h",
        autoFix: next,
      };
    case "markdown-suffix":
      return {
        why: "Agents that can't set headers (and people pasting links into chats) use the `.md` URL. It also makes markdown pages linkable from llms.txt.",
        where: sdkWhere.length ? sdkWhere : ["your router"],
        how: sdkFixes
          ? setup("Check `markdown.suffix` is not false.")
          : `Serve the markdown version of each page at the same path plus .md (${String(data.url ?? "/page.md")}), with / → /index.md.`,
        effort: sdkFixes ? "2 min" : "30 min",
        autoFix: next,
      };
    case "llms-txt":
      return {
        why: "/llms.txt is the table of contents agents read before anything else (llmstxt.org): one H1, a short summary, links to your pages' markdown.",
        where: p.llms ? [p.llms] : sdkWhere.length ? sdkWhere : ["/llms.txt at the site root"],
        how: p.llms
          ? `Your own ${p.llms} is served instead of the generated one. Make it start with "# Site name" and list pages as "- [Title](https://site/page.md): what it is", or delete it and let agent-ready generate one from your sitemap.`
          : sdkFixes
            ? setup("llms.txt is generated from your sitemap (or a crawl): check `llmsTxt` is not false.")
            : "# Site name\n\n> One sentence on what the site is.\n\n## Pages\n\n- [Docs](https://example.com/docs.md): how to use it",
        effort: "5 min",
        autoFix: next && !p.llms,
      };
    case "robots": {
      const blocked = Array.isArray(data.blocked) ? (data.blocked as string[]) : [];
      const groups = blocked.map((b) => `User-agent: ${b}\nAllow: /`).join("\n\n");
      return {
        why: "If robots.txt blocks AI crawlers and user agents (GPTBot, ClaudeBot, ChatGPT-User, PerplexityBot…), assistants can't read or cite your pages, and agent-readiness scans mark you down.",
        where: [p.robots ?? (sdkFixes ? (next ? nextConfigFile(p) : serverFile(p)) : "/robots.txt")],
        how:
          p.robots || !sdkFixes
            ? `Remove the Disallow rules for these bots${p.robots ? ` in ${p.robots}` : ""}, or add:\n${groups || "User-agent: *\nAllow: /"}`
            : `agent-ready writes robots.txt for you: \`robots: { aiBots: "allow" }\` (the default). Blocking on purpose? Leave it; this check only measures access.`,
        effort: "2 min",
        autoFix: false,
      };
    }
    case "json-ld":
      return {
        why: "Structured data tells agents and search engines what a page *is* (article, product, organization) without guessing from layout.",
        where: [p.layout ?? (next ? `${p.appDir ?? "app"}/layout.tsx` : "the <head> of your pages")],
        how: next
          ? `In ${p.layout ?? "app/layout.tsx"} (and per page for articles/products):\n<script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify({\n  "@context": "https://schema.org", "@type": "WebSite", name: "Example", url: "https://example.com",\n}) }} />`
          : `<script type="application/ld+json">{"@context":"https://schema.org","@type":"WebSite","name":"Example","url":"https://example.com"}</script>`,
        effort: "10 min",
        autoFix: false,
      };
    case "markdown-link":
      return {
        why: "A Link header or <link rel=\"alternate\" type=\"text/markdown\"> tells an agent that landed on the HTML where the markdown version is.",
        where: sdkWhere.length ? sdkWhere : ["response headers or <head>"],
        how: sdkFixes
          ? setup("Check `linkHeader` is not false, or render <AgentLinks /> from \"@aayan91/agent-ready/next\" in your layout.")
          : `Link: </page.md>; rel="alternate"; type="text/markdown"`,
        effort: "2 min",
        autoFix: next,
      };
    case "ssr-ratio":
      return {
        why: "Most agents don't run JavaScript. Text that only appears after hydration is invisible to them (and to the HTML→markdown conversion).",
        where: next ? ["pages or components marked \"use client\" that fetch their content in the browser"] : ["client-side rendered views"],
        how: next
          ? "Fetch data in Server Components (async components, no useEffect fetch) and keep \"use client\" for interactive leaves. For pages that must stay client-only, write a markdown twin with `npx @aayan91/agent-ready pages <url>`."
          : "Render the content on the server (SSR or static generation), or serve a hand-written markdown version for agents.",
        effort: "1 h+",
        autoFix: false,
      };
    case "markdown-headers":
      return {
        why: "Without `Vary: Accept`, a CDN can cache the markdown and serve it to browsers (or the reverse); without a canonical Link, search engines may index the markdown as duplicate content.",
        where: sdkWhere.length ? sdkWhere : ["the response that serves markdown"],
        how: sdkFixes ? setup("agent-ready sends both on every markdown response; a CDN or proxy in front may be stripping them.") : "Add `Vary: Accept` and `Link: <https://example.com/page>; rel=\"canonical\"` to markdown responses.",
        effort: "5 min",
        autoFix: next,
      };
    case "content-signal":
      return {
        why: "Content-Signal (contentsignals.org) states in robots.txt whether AI may use your content for search, as live answer input, or for training. Cloudflare's scan looks for it.",
        where: next || (node && !p.robots) ? [next ? nextConfigFile(p) : serverFile(p)] : [p.robots ?? "/robots.txt"],
        how:
          sdkFixes && !p.robots
            ? "In the agent-ready options (on by default as search=yes, ai-input=yes): `contentSignals: { search: true, aiInput: true, aiTrain: false }` (pick your own terms)."
            : `Add under \`User-agent: *\`${p.robots ? ` in ${p.robots}` : ""}:\nContent-Signal: search=yes, ai-input=yes, ai-train=no`,
        effort: "1 min",
        autoFix: next && !p.robots,
      };
    case "sitemap": {
      const issues = Array.isArray(data.issues) ? (data.issues as string[]) : [];
      const own = p.sitemap;
      const base =
        next && !own
          ? `agent-ready serves /sitemap.xml (from a crawl of your links) when you have none. For full control add ${p.appDir ?? "app"}/sitemap.ts:\nexport default function sitemap() {\n  return [{ url: "https://example.com/", lastModified: new Date() }];\n}`
          : own
            ? `Fix ${own}: list every public page with absolute URLs on this host.`
            : "Publish /sitemap.xml listing every public page, and reference it from robots.txt.";
      return {
        why: "The sitemap is how agents (and llms.txt, sitemap.md and the MCP server) find every page. robots.txt should point to it, and every URL in it should load.",
        where: [own ?? (next ? `${p.appDir ?? "app"}/sitemap.ts` : node ? serverFile(p) : "/sitemap.xml"), ...(issues.some((i) => /robots/.test(i)) ? [p.robots ?? "/robots.txt"] : [])],
        how: `${issues.length ? `Found: ${issues.join("; ")}.\n` : ""}${base}${issues.some((i) => /robots/.test(i)) ? "\nIn robots.txt: Sitemap: https://example.com/sitemap.xml" : ""}`,
        effort: "10 min",
        autoFix: next && !own,
      };
    }
    case "not-found":
      return {
        why: "A soft 404 (HTTP 200 for a missing page) makes agents index error pages as content and hides broken links from them.",
        where: next ? [p.notFound ?? `${p.appDir ?? "app"}/not-found.tsx`, "dynamic routes ([slug]/page.tsx)"] : node ? [serverFile(p)] : ["your server's fallback route"],
        how: next
          ? 'In dynamic routes call `notFound()` from "next/navigation" when the record is missing; add app/not-found.tsx for the page. A catch-all that renders a shell for every path needs the same.'
          : node
            ? "Make the last handler answer 404: app.use((req, res) => res.status(404).send(\"Not found\"))"
            : "Return HTTP 404 for unknown URLs (SPA hosts: turn off the \"rewrite everything to index.html\" fallback or add a 404 route).",
        effort: "10 min",
        autoFix: false,
      };
    case "agent-skills":
      return {
        why: "The Agent Skills index (/.well-known/agent-skills/index.json) tells an agent how to use your site in a few lines, so it doesn't have to work it out by trial.",
        where: sdkWhere.length ? sdkWhere : ["/.well-known/agent-skills/index.json"],
        how: sdkFixes ? setup("Check `discovery` is not false.") : 'Publish {"skills":[{"name":"read-example","type":"skill-md","url":"/.well-known/agent-skills/read-example/SKILL.md"}]} and the SKILL.md it points to.',
        effort: sdkFixes ? "2 min" : "20 min",
        autoFix: next,
      };
    case "mcp":
      return {
        why: "An MCP server lets agents list, search and read your pages as tools; the server card at /.well-known/mcp/server-card.json lets them find it. Scanners check both.",
        where: sdkWhere.length ? sdkWhere : ["/.well-known/mcp/server-card.json and your MCP endpoint"],
        how: sdkFixes
          ? setup("Check `mcp` is not false and that your own /mcp route (if any) answers `initialize`.")
          : "Serve an MCP Streamable HTTP endpoint (POST JSON-RPC) and describe it in /.well-known/mcp/server-card.json with `transport.url` and `serverInfo.name`.",
        effort: sdkFixes ? "2 min" : "2 h",
        autoFix: next,
      };
  }
}

/** Paths in a remedy relative to the user's shell, for display. */
export function displayPath(p: Project, file: string, shellCwd: string): string {
  if (!p.root || file.includes(" ") || file.startsWith("/")) return file;
  const rel = relative(shellCwd, join(p.root, file));
  // Far from the shell's folder: the project-relative path reads better.
  return !rel || rel.startsWith("../../") ? file : rel;
}
