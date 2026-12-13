# Internal contract (for parallel work)

Package: `agent-ready` in `packages/agent-ready`. TypeScript strict, ESM, built with tsup, tested with vitest.
Shared constants and option types live in `src/next/types.ts`. Do not change them without the lead.

## Core (`src/core`, framework-free, runs in Node 20+ and edge-compatible runtimes)
```ts
export interface PageMeta { title?: string; description?: string; canonical?: string; lang?: string }
export interface MarkdownResult { markdown: string; meta: PageMeta }
/** html: full page HTML. url: absolute URL of the page (for absolute links + canonical fallback).
 *  Returns markdown WITH YAML frontmatter (title, description, canonical/url) at the top. */
export function htmlToMarkdown(html: string, opts: { url: string; frontmatter?: boolean }): MarkdownResult;
export function extractMeta(html: string, url: string): PageMeta;
export interface LlmsPage { url: string; title?: string; description?: string }
/** Spec: https://llmstxt.org — H1 title, > description blockquote, ## sections grouped by first path segment,
 *  "- [Title](url.md): description" lines (link to the .md version). */
export function buildLlmsTxt(opts: { title: string; description?: string; pages: LlmsPage[]; markdownLinks?: boolean }): string;
/** Parse a sitemap.xml string into absolute URLs. */
export function parseSitemap(xml: string): string[];
/** Glob match for exclude patterns: "*" one segment, "**" any depth. */
export function matchesAny(pathname: string, patterns: string[]): boolean;
```
`src/index.ts` re-exports everything from core.

## Next.js (`src/next`)
- `src/next/index.ts` exports `withAgent`, `llmsTxt`, `llmsFullTxt`, `AgentLinks`, and the types.
- `withAgent(nextConfig, options)` → nextConfig with: merged `rewrites()` (beforeFiles; handle user rewrites being
  undefined, an array, or `{beforeFiles, afterFiles, fallback}`), `env[CONFIG_ENV]` = JSON resolved options, and
  `headers()` adding the Link header when `linkHeader` is true. Rewrites (all with
  `missing: [{type:"header", key: INTERNAL_HEADER}]`):
  1. `Accept` contains `text/markdown` → `${INTERNAL_ROUTE}/:path*`
  2. `/:path*.md` suffix (verify syntax) → `${INTERNAL_ROUTE}/:path*`; `/index.md` → `${INTERNAL_ROUTE}` (home)
  3. opt-in bots (`has` user-agent header regex) → same.
  Excluded paths must not be rewritten (or the handler returns 404 for them; both is fine).
- `src/next/markdown-route.ts` exports `GET(request, { params })` for `app/agent-ready/[[...path]]/route.ts`.
  Builds the page path from params, rejects excluded / traversal / absolute-URL paths (404), fetches the SAME ORIGIN
  page with `Accept: text/html` and `INTERNAL_HEADER: 1`, converts with core, returns
  `text/markdown; charset=utf-8`, `Vary: Accept`, `Cache-Control: public, s-maxage=3600, stale-while-revalidate=86400`.
  Non-200 or non-HTML upstream → 404 with a short markdown body. Never fetch another host.
- `llmsTxt({ title, description?, routes? })` and `llmsFullTxt({ title, description?, routes?, limit? = 50 })`:
  route handler factories returning `GET`. Pages from `routes` if given, else from same-origin `/sitemap.xml`.
  Titles/descriptions are read by fetching each page (bounded concurrency 5, timeout), excluded paths skipped.
- `AgentLinks({ path })`: server component rendering `<link rel="alternate" type="text/markdown" href=...>`.

## CLI (`src/cli/index.ts`, bin `agent-ready`)
- `agent-ready init [--yes] [--cwd dir]`: detects Next app dir (`app/` or `src/app/`), writes
  `app/agent-ready/[[...path]]/route.ts` (`export { GET } from "agent-ready/next/markdown-route";`),
  `app/llms.txt/route.ts`, `app/llms-full.txt/route.ts`, and wraps next.config.(ts|mjs|js) with withAgent.
  Shows a diff, asks before writing (unless --yes), idempotent.
- `agent-ready check <url> [--json] [--min N]`: checks markdown via Accept and via .md, /llms.txt, robots.txt AI
  bot blocks (GPTBot, OAI-SearchBot, ClaudeBot, PerplexityBot, Google-Extended), JSON-LD, server-rendered text
  ratio (Playwright if importable, else skipped), score 0-100 with reasons, exit 1 if below --min.
  No dependencies beyond node built-ins + core + optional playwright.

## Example (`examples/next-app`)
Next 16 App Router app using `agent-ready` via `workspace:*`: home, blog with 3 posts, docs page (code block +
table), pricing, `/client-only` (content rendered only in the browser via useEffect), `/dashboard` (excluded),
`app/sitemap.ts`. e2e script `e2e/run.mjs` builds, starts on :3000, runs the curl-equivalent assertions.
