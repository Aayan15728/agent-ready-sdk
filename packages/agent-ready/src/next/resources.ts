/**
 * Generated agent resources, served by the internal route at /agent-ready/.resource/<kind>:
 *
 *   /robots.txt                                  robots     (`robots`, default on)
 *   /llms.txt, /llms-full.txt                    llms, llms-full (`llmsTxt`, default on)
 *   /.well-known/mcp/server-card.json            mcp-card   (`mcp`, default on)
 *   /sitemap.md                                  sitemap-md (always)
 *   /.well-known/agent-skills/index.json         skills     (`discovery`, default on)
 *   /.well-known/agent-skills/<name>/SKILL.md    skill-md   (`discovery`)
 *   /.well-known/ard.json                        ard        (`discovery`)
 *   /.well-known/api-catalog                     api-catalog (`apiCatalog`, default on)
 *   /.well-known/openapi.json                    openapi    (`apiCatalog`)
 *
 * Everything here describes what the site really serves: the markdown twins, llms.txt, sitemap.md and
 * the read-only MCP server. Nothing claims OAuth, payments or an API the site does not have.
 */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { CACHE_CONTROL, contentSignalValue } from "./config.js";
import { context, crawlPaths, fetchHtml, pageUrl, resolvePaths } from "./llms.js";
import { extractMeta } from "../core/index.js";
import { mapLimit } from "./http.js";
import { cachedText } from "./cache.js";
import { llmsFullTxt, llmsTxt } from "./llms.js";
import { buildServerCard } from "./mcp.js";
import type { AiBotStance, ResolvedAgentReadyOptions } from "./types.js";

export const RESOURCE_KINDS = ["robots", "sitemap-md", "sitemap-xml", "skills", "skill-md", "ard", "api-catalog", "openapi", "llms", "llms-full", "mcp-card"] as const;
export type ResourceKind = (typeof RESOURCE_KINDS)[number];

export const SKILLS_INDEX_PATH = "/.well-known/agent-skills/index.json";
export const ARD_PATH = "/.well-known/ard.json";
export const API_CATALOG_PATH = "/.well-known/api-catalog";
export const OPENAPI_PATH = "/.well-known/openapi.json";
export const MCP_CARD_PATH = "/.well-known/mcp/server-card.json";
export const AGENT_SKILLS_SCHEMA = "https://schemas.agentskills.io/discovery/0.2.0/schema.json";

/**
 * Known AI crawlers and user-directed agents (OpenAI, Anthropic, Perplexity, Google, Apple, Meta,
 * Amazon, Common Crawl, ByteDance, Cohere).
 */
export const AI_BOTS = [
  "GPTBot",
  "OAI-SearchBot",
  "ChatGPT-User",
  "ClaudeBot",
  "Claude-SearchBot",
  "Claude-User",
  "PerplexityBot",
  "Perplexity-User",
  "Google-Extended",
  "Applebot-Extended",
  "meta-externalagent",
  "Amazonbot",
  "CCBot",
  "Bytespider",
  "cohere-ai",
] as const;

const PLAIN = "text/plain; charset=utf-8";
const MARKDOWN = "text/markdown; charset=utf-8";

export function isResourceKind(v: string | null): v is ResourceKind {
  return v !== null && (RESOURCE_KINDS as readonly string[]).includes(v);
}

export async function serveResource(kind: ResourceKind, request: Request, config: ResolvedAgentReadyOptions): Promise<Response> {
  const enabled =
    kind === "robots" ? config.robots !== null
    : kind === "api-catalog" || kind === "openapi" ? config.apiCatalog
    : kind === "sitemap-md" ? config.sitemapMd
    : kind === "sitemap-xml" ? config.sitemap === "generate"
    : kind === "llms" || kind === "llms-full" ? config.llms !== null
    : kind === "mcp-card" ? config.mcp !== null
    : config.discovery;
  if (!enabled) return plainNotFound();

  switch (kind) {
    case "robots":
      return respond(buildRobotsTxt(config), PLAIN);
    case "sitemap-md":
      return cachedText(request, `sitemap-md:${context(request).origin}`, config.cacheTtl, async () => ({
        body: await buildSitemapMd(request, config),
        headers: { "Content-Type": MARKDOWN, ...signalHeaders(config) },
      }));
    case "sitemap-xml":
      return cachedText(request, `sitemap-xml:${context(request).origin}`, Math.max(300, config.cacheTtl), async () => ({
        body: await buildSitemapXml(request, config),
        headers: { "Content-Type": "application/xml; charset=utf-8" },
      }));
    case "skills": {
      const skill = buildSkillMd(config);
      return json(buildSkillsIndex(config, skill), "application/json");
    }
    case "skill-md":
      return respond(buildSkillMd(config), MARKDOWN);
    case "ard":
      return json(buildArdCatalog(config), "application/json");
    case "api-catalog":
      return json(buildApiCatalog(config), "application/linkset+json");
    case "openapi":
      return json(buildOpenApi(config), "application/json");
    case "llms":
      return llmsTxt({ ...llmsBase(config) })(request);
    case "llms-full":
      return llmsFullTxt({ ...llmsBase(config), limit: config.llms!.fullLimit })(request);
    case "mcp-card":
      return json(buildServerCard(config), "application/json");
  }
}

function llmsBase(config: ResolvedAgentReadyOptions) {
  const l = config.llms!;
  return { title: l.title, description: l.description ?? undefined, routes: l.routes ?? undefined, autoDescription: true };
}

// ---------------------------------------------------------------------------------------------
// robots.txt
// ---------------------------------------------------------------------------------------------

/**
 * robots.txt with explicit AI bot groups. Per RFC 9309 a crawler obeys only its most specific group,
 * so the global Disallow paths are repeated in every group. The Content-Signal directive is written
 * in every group as well.
 */
export function buildRobotsTxt(config: ResolvedAgentReadyOptions): string {
  const robots = config.robots ?? { aiBots: "allow" as AiBotStance, disallow: [] };
  const signal = contentSignalValue(config.contentSignals);
  const disallow = robots.disallow.map((p) => `Disallow: ${p}`);
  const group = (agents: string[], stance: AiBotStance): string[] => [
    ...agents.map((a) => `User-agent: ${a}`),
    ...(signal ? [`Content-Signal: ${signal}`] : []),
    ...(stance === "disallow" ? ["Disallow: /"] : ["Allow: /", ...disallow]),
    "",
  ];

  const site = config.siteUrl;
  const lines = ["# Generated by agent-ready (https://www.npmjs.com/package/@aayan91/agent-ready)", "#"];
  lines.push("# AI agents: this site has a version made for you.");
  if (config.llmsTxt) lines.push(`#   Index:      ${site}/llms.txt`);
  if (config.sitemapMd) lines.push(`#   All pages:  ${site}/sitemap.md (markdown; or add .md to any page URL)`);
  else lines.push(`#   Markdown:   add .md to any page URL, or send Accept: text/markdown`);
  if (config.mcp) lines.push(`#   MCP server: ${site}${config.mcp} (read-only, no auth)`);
  lines.push("");
  lines.push(...group(["*"], "allow"));

  const stanceOf = (bot: string): AiBotStance => {
    if (typeof robots.aiBots === "string") return robots.aiBots;
    const hit = Object.entries(robots.aiBots).find(([k]) => k.toLowerCase() === bot.toLowerCase());
    return hit ? hit[1] : "allow";
  };
  const extra = typeof robots.aiBots === "string" ? [] : Object.keys(robots.aiBots).filter((k) => !AI_BOTS.some((b) => b.toLowerCase() === k.toLowerCase()));
  const bots = [...AI_BOTS, ...extra];
  const allowed = bots.filter((b) => stanceOf(b) === "allow");
  const blocked = bots.filter((b) => stanceOf(b) === "disallow");
  if (allowed.length) lines.push(...group(allowed, "allow"));
  if (blocked.length) lines.push(...group(blocked, "disallow"));

  if (config.sitemap !== "off") lines.push(`Sitemap: ${config.siteUrl}/sitemap.xml`);
  return `${lines.join("\n")}\n`;
}

// ---------------------------------------------------------------------------------------------
// sitemap.md
// ---------------------------------------------------------------------------------------------

async function buildSitemapMd(request: Request, config: ResolvedAgentReadyOptions): Promise<string> {
  const ctx = context(request);
  const paths = await resolvePaths(ctx, config.llms?.routes ?? undefined);
  const pages = await mapLimit(paths, 5, async (path) => {
    const html = await fetchHtml(ctx, path);
    const url = pageUrl(ctx, path);
    const meta = html ? extractMeta(html, url) : null;
    const clean = (t: string | undefined) => (t ?? "").replace(/[[\]\n]/g, " ").replace(/\s+/g, " ").trim();
    return { path, title: clean(meta?.title) || path, description: clean(meta?.description) };
  });

  const site = config.siteUrl;
  const how = [config.markdown.suffix ? "add `.md` to any page URL" : "", config.markdown.negotiation ? "send `Accept: text/markdown`" : ""].filter(Boolean).join(" or ");
  const lines = [`# ${config.siteName} sitemap`, "", `> Every public page of ${config.siteName}, linked to its markdown version${how ? ` (${how})` : ""}.`, ""];
  const also = [config.llmsTxt ? `[llms.txt](${site}/llms.txt)` : "", config.llms ? `[full text](${site}/llms-full.txt)` : "", config.mcp ? `[MCP server](${site}${config.mcp})` : "", config.sitemap !== "off" ? `[sitemap.xml](${site}/sitemap.xml)` : ""].filter(Boolean);
  if (also.length) lines.push(`Also: ${also.join(" · ")}`, "");

  // Group by first path segment; sections with a single page go under "Pages".
  const groups = new Map<string, typeof pages>();
  const counts = new Map<string, number>();
  for (const p of pages) {
    const seg = p.path === "/" ? "" : p.path.split("/")[1] ?? "";
    counts.set(seg, (counts.get(seg) ?? 0) + 1);
  }
  for (const p of pages) {
    const seg = p.path === "/" ? "" : p.path.split("/")[1] ?? "";
    const name = p.path === "/" ? "Home" : (counts.get(seg) ?? 0) > 1 ? sectionName(seg) : "Pages";
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name)!.push(p);
  }
  for (const [name, items] of groups) {
    lines.push(`## ${name}`, "");
    for (const p of items) lines.push(`- [${p.title}](${markdownUrl(config, p.path)})${p.description ? `: ${p.description}` : ""}`);
    lines.push("");
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

function sectionName(segment: string): string {
  let s = segment;
  try {
    s = decodeURIComponent(segment);
  } catch {
    /* keep */
  }
  s = s.replace(/[-_]+/g, " ").trim();
  return s ? s[0]!.toUpperCase() + s.slice(1) : "Pages";
}

/** sitemap.xml from the crawl, for sites without their own (sitemaps.org protocol). */
async function buildSitemapXml(request: Request, config: ResolvedAgentReadyOptions): Promise<string> {
  const ctx = context(request);
  const paths = await crawlPaths(ctx);
  const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const urls = paths.map((p) => `  <url><loc>${esc(pageUrl(ctx, p))}</loc></url>`);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<!-- Generated by agent-ready from the site's links.${config.sitemapMd ? ` Markdown versions: ${esc(config.siteUrl)}/sitemap.md` : ""} -->\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join("\n")}\n</urlset>\n`;
}

/** URL of a page's markdown twin: `.md` suffix when enabled, else the page URL (negotiated). */
export function markdownUrl(config: ResolvedAgentReadyOptions, path: string): string {
  if (!config.markdown.suffix) return `${config.siteUrl}${path === "/" ? "/" : path}`;
  return `${config.siteUrl}${path === "/" ? "/index.md" : `${path}.md`}`;
}

// ---------------------------------------------------------------------------------------------
// Agent Skills discovery (v0.2) with one generated skill: how to read this site.
// ---------------------------------------------------------------------------------------------

export function skillName(config: ResolvedAgentReadyOptions): string {
  const slug = config.siteName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-{2,}/g, "-");
  return `read-${slug || "site"}`.slice(0, 64).replace(/-+$/, "");
}

export function skillMdPath(config: ResolvedAgentReadyOptions): string {
  return `/.well-known/agent-skills/${skillName(config)}/SKILL.md`;
}

export function buildSkillMd(config: ResolvedAgentReadyOptions): string {
  const name = skillName(config);
  const site = config.siteUrl;
  const how: string[] = [];
  if (config.markdown.negotiation) how.push(`- Request any page with the header \`Accept: text/markdown\` to get clean markdown instead of HTML.`);
  if (config.markdown.suffix) how.push(`- Or add \`.md\` to any page URL (\`${site}/pricing\` → \`${site}/pricing.md\`; the home page is \`${site}/index.md\`).`);
  const indexes = config.sitemapMd ? [`- \`${site}/sitemap.md\`: every public page, linked to its markdown version.`] : [];
  if (config.mcp) {
    indexes.push(`- MCP server (Streamable HTTP, no auth): \`${site}${config.mcp}\` with read-only tools \`list_pages\`, \`search_pages\` and \`read_page\`.`);
  }
  if (indexes.length === 0 && !config.llmsTxt) indexes.push("- Follow the links on the home page; every page has a markdown version.");
  if (config.llmsTxt) {
    indexes.unshift(`- \`${site}/llms.txt\`: a short index of the site.`, `- \`${site}/llms-full.txt\`: the full text of the main pages in one file.`);
  }
  return [
    "---",
    `name: ${name}`,
    `description: Read ${config.siteName} (${site}) as clean markdown. Use when you need content from this website.`,
    "---",
    "",
    `# Reading ${config.siteName}`,
    "",
    "This site serves a markdown version of its public pages, made from the same content people see.",
    "",
    "## Get a page as markdown",
    "",
    ...how,
    "- Markdown responses start with YAML frontmatter (title, description, url) and send an `x-markdown-tokens` header with a size estimate.",
    "",
    "## Find pages",
    "",
    ...indexes,
    "",
    "## Notes",
    "",
    "- Cite the page URL from the frontmatter, not the .md URL.",
    "- Pages behind sign-in are not available.",
    "",
  ].join("\n");
}

export function sha256(text: string): string {
  return `sha256:${createHash("sha256").update(text, "utf8").digest("hex")}`;
}

export function buildSkillsIndex(config: ResolvedAgentReadyOptions, skillMd: string) {
  return {
    $schema: AGENT_SKILLS_SCHEMA,
    skills: [
      {
        name: skillName(config),
        type: "skill-md",
        description: `Read ${config.siteName} as clean markdown: ${["per-page markdown", config.sitemapMd ? "sitemap.md" : "", config.llmsTxt ? "llms.txt" : ""].filter(Boolean).join(", ")}.`,
        url: `${config.siteUrl}${skillMdPath(config)}`,
        digest: sha256(skillMd),
      },
    ],
  };
}

// ---------------------------------------------------------------------------------------------
// ARD (Agentic Resource Discovery) catalog
// ---------------------------------------------------------------------------------------------

export function buildArdCatalog(config: ResolvedAgentReadyOptions) {
  const host = new URL(config.siteUrl).host.replace(/:/g, "-");
  const urn = (id: string) => `urn:air:${host}:${id}`;
  const site = config.siteUrl;
  const entries: Record<string, string>[] = [];
  if (config.llmsTxt) {
    entries.push(
      { identifier: urn("llms-txt"), displayName: "llms.txt", description: "Short index of the site for language models.", mediaType: "text/plain", url: `${site}/llms.txt` },
      { identifier: urn("llms-full-txt"), displayName: "llms-full.txt", description: "Full text of the main pages in one file.", mediaType: "text/plain", url: `${site}/llms-full.txt` },
    );
  }
  if (config.sitemapMd) {
    entries.push({ identifier: urn("sitemap-md"), displayName: "Markdown sitemap", description: "Every public page, linked to its markdown version.", mediaType: "text/markdown", url: `${site}/sitemap.md` });
  }
  entries.push(
    { identifier: urn("agent-skills"), displayName: "Agent Skills index", description: `Skill explaining how to read ${config.siteName}.`, mediaType: "application/json", url: `${site}${SKILLS_INDEX_PATH}` },
  );
  if (config.mcp) {
    entries.push({ identifier: urn("mcp-server"), displayName: "MCP server", description: "Read-only MCP server: list, search and read pages.", mediaType: "application/json", url: `${site}${MCP_CARD_PATH}` });
  }
  if (config.apiCatalog) {
    entries.push({ identifier: urn("api-catalog"), displayName: "API catalog", description: "RFC 9727 catalog of the read-only content API.", mediaType: "application/linkset+json", url: `${site}${API_CATALOG_PATH}` });
  }
  return { specVersion: "0.91", name: config.siteName, url: `${site}/`, entries };
}

// ---------------------------------------------------------------------------------------------
// RFC 9727 API catalog + OpenAPI for the read-only markdown endpoints
// ---------------------------------------------------------------------------------------------

export function buildApiCatalog(config: ResolvedAgentReadyOptions) {
  const site = config.siteUrl;
  const entry: Record<string, unknown> = {
    anchor: `${site}/`,
    "service-desc": [{ href: `${site}${OPENAPI_PATH}`, type: "application/vnd.oai.openapi+json" }],
    "service-doc": [{ href: config.sitemapMd ? `${site}/sitemap.md` : config.llmsTxt ? `${site}/llms.txt` : `${site}${skillMdPath(config)}`, type: config.sitemapMd || !config.llmsTxt ? "text/markdown" : "text/plain" }],
  };
  return { linkset: [entry] };
}

export function buildOpenApi(config: ResolvedAgentReadyOptions) {
  const md = { content: { "text/markdown": { schema: { type: "string" } } } };
  const paths: Record<string, unknown> = {};
  if (config.markdown.negotiation) {
    paths["/{path}"] = {
      get: {
        operationId: "getPageMarkdown",
        summary: "A page as markdown (content negotiation)",
        parameters: [
          { name: "path", in: "path", required: true, schema: { type: "string" }, description: "Page path, e.g. blog/hello" },
          { name: "Accept", in: "header", required: true, schema: { type: "string", enum: ["text/markdown"] } },
        ],
        responses: { "200": { description: "Markdown with YAML frontmatter", ...md }, "404": { description: "No such page", ...md } },
      },
    };
  }
  if (config.markdown.suffix) {
    paths["/{path}.md"] = {
      get: {
        operationId: "getPageMarkdownSuffix",
        summary: "A page as markdown (.md suffix; /index.md is the home page)",
        parameters: [{ name: "path", in: "path", required: true, schema: { type: "string" } }],
        responses: { "200": { description: "Markdown with YAML frontmatter", ...md }, "404": { description: "No such page", ...md } },
      },
    };
  }
  if (config.sitemapMd) paths["/sitemap.md"] = { get: { operationId: "getSitemapMarkdown", summary: "Every public page, linked to its markdown version", responses: { "200": { description: "Markdown list of pages", ...md } } } };
  return {
    openapi: "3.1.0",
    info: { title: `${config.siteName} content`, version: "1.0.0", description: "Read-only markdown versions of this site's public pages." },
    servers: [{ url: config.siteUrl }],
    paths,
  };
}

// ---------------------------------------------------------------------------------------------
// Hand-written markdown overrides (markdown.dir)
// ---------------------------------------------------------------------------------------------

/** Reads `<dir>/<path>.md` (`<dir>/index.md` for "/"), or null. Never leaves the folder. */
export async function readOverride(config: ResolvedAgentReadyOptions, path: string, cwd = process.cwd()): Promise<string | null> {
  if (!config.markdown.dir) return null;
  const root = resolve(cwd, config.markdown.dir);
  let rel: string;
  try {
    rel = path === "/" ? "index" : decodeURIComponent(path.slice(1));
  } catch {
    return null;
  }
  const file = resolve(join(root, `${rel}.md`));
  if (!file.startsWith(root + sep)) return null;
  try {
    return stripSourceHash(await readFile(file, "utf8"));
  } catch {
    return null;
  }
}

/** Removes the `source_sha256` bookkeeping line `agent-ready pages` adds; agents don't need it. */
export function stripSourceHash(md: string): string {
  const m = /^---\n([\s\S]*?)\n---/.exec(md);
  if (!m) return md;
  const kept = m[1]!.split("\n").filter((l) => !/^source_sha256:/.test(l));
  return `---\n${kept.join("\n")}\n---${md.slice(m[0].length)}`;
}

// ---------------------------------------------------------------------------------------------

export function signalHeaders(config: ResolvedAgentReadyOptions): Record<string, string> {
  const v = contentSignalValue(config.contentSignals);
  return v ? { "Content-Signal": v } : {};
}

function respond(body: string, type: string, extra: Record<string, string> = {}): Response {
  return new Response(body, { status: 200, headers: { "Content-Type": type, "Cache-Control": CACHE_CONTROL, ...extra } });
}

function json(data: unknown, type: string): Response {
  return respond(`${JSON.stringify(data, null, 2)}\n`, type, { "Access-Control-Allow-Origin": "*" });
}

function plainNotFound(): Response {
  return new Response("Not found\n", { status: 404, headers: { "Content-Type": PLAIN, "Cache-Control": "public, s-maxage=60" } });
}
