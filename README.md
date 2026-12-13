# agent-ready

Make your Next.js site readable by AI agents in one command.

```bash
npx agent-ready init
```

Every page gets a clean markdown version for agents, generated from the same HTML people see. You also get `llms.txt`, AI bot rules in `robots.txt`, Content Signals, and the discovery files agent-readiness scanners look for.

```bash
curl https://your-site.com/pricing                            # HTML, as always
curl -H "Accept: text/markdown" https://your-site.com/pricing  # clean markdown
curl https://your-site.com/pricing.md                          # same markdown
```

## What you get

| | Path | Default |
| --- | --- | --- |
| Markdown for every page (content negotiation) | `Accept: text/markdown` on any URL | on |
| Markdown for every page (suffix) | `/page.md`, `/index.md` for the home page | on |
| Hand-written markdown for chosen pages, with drift checks | `markdown.dir` + `npx agent-ready pages` | off |
| Preview of what agents get, next to each page | `/agent-ready/.preview` | dev only |
| llms.txt and llms-full.txt | `/llms.txt`, `/llms-full.txt` | added by `init` |
| Markdown sitemap | `/sitemap.md` | on |
| Discovery links on every page | `Link: rel="alternate"`, `rel="describedby"` | on |
| Agent Skills index (v0.2) with a generated "how to read this site" skill | `/.well-known/agent-skills/index.json` | on |
| ARD catalog of the site's agent resources | `/.well-known/ard.json` | on |
| robots.txt with explicit rules for 15 AI crawlers and agents | `/robots.txt` | off |
| Content Signals (`search`, `ai-input`, `ai-train`) | robots.txt and `Content-Signal` header | off |
| RFC 9727 API catalog + OpenAPI for the read-only markdown endpoints | `/.well-known/api-catalog`, `/.well-known/openapi.json` | off |
| Readiness check for any URL | `npx agent-ready check <url>` | |

Markdown responses carry YAML frontmatter (title, description, url), `Vary: Accept`, `Link: rel="canonical"` back to the HTML page, an `x-markdown-tokens` estimate, CDN cache headers and an `ETag` (repeat requests get `304 Not Modified`).

## Setup

`npx agent-ready init` shows a diff and asks before it writes anything. It does this:

```ts
// next.config.ts
import { withAgent } from "agent-ready/next";

export default withAgent(nextConfig, {
  siteUrl: "https://your-site.com",
  exclude: ["/dashboard/**"],

  // Optional. Your policy for AI use of your content (https://contentsignals.org).
  contentSignals: { search: true, aiInput: true, aiTrain: false },
  // Optional. Serves /robots.txt with explicit AI bot rules. Remove app/robots.ts when you use it.
  robots: { aiBots: "allow", disallow: ["/dashboard"] },
});
```

```ts
// app/agent-ready/[[...path]]/route.ts
export { GET } from "agent-ready/next/markdown-route";
```

```ts
// app/llms.txt/route.ts (llms-full.txt is the same with llmsFullTxt)
import { llmsTxt } from "agent-ready/next";
export const GET = llmsTxt({ title: "Your site", description: "One line about it." });
```

## Dual pages: HTML for people, markdown for agents

Each page has two versions. You choose how agents reach the markdown, and you can hand-write it for any page:

```ts
withAgent(nextConfig, {
  siteUrl: "https://your-site.com",
  markdown: {
    negotiation: true, // Accept: text/markdown on the normal URL
    suffix: true,      // /page.md
    dir: "agent",      // agent/pricing.md replaces the converted /pricing
  },
});
```

With `dir`, a file at `agent/<path>.md` (`agent/index.md` for the home page) is served as is. Pages without a file keep the converted markdown. Responses say which one was served: `X-Markdown-Source: hand-written` or `converted`.

You don't have to start from scratch. Export the converted markdown, edit it, and check it later:

```bash
npx agent-ready pages http://localhost:3000                  # every page in your sitemap → agent/<path>.md
npx agent-ready pages http://localhost:3000 --only /pricing  # just one page
npx agent-ready pages http://localhost:3000 --check          # exit 1 if an HTML page changed after you exported it
```

Each exported file records a `source_sha256` of the converted markdown in its frontmatter (it is stripped before serving). `--check` compares it with what the page converts to now, so a pricing change on the HTML page fails CI until you update the markdown too. Agents should get the same facts people do.

### Preview

Open `/agent-ready/.preview` while `next dev` runs. It lists every page with its markdown source, token count, size against the HTML and render time, and flags pages that convert to almost nothing (usually client-rendered). Click a page to see it next to the markdown agents get. The preview is off in production unless you set `preview: true`; it shows only public pages and is `noindex`.

## Options

| Option | Type | Default |
| --- | --- | --- |
| `siteUrl` | string, required | |
| `siteName` | string | the siteUrl host |
| `exclude` | glob[] (`*` one segment, `**` any depth) | `/api/**`, `/_next/**` always excluded |
| `markdown` | `{ negotiation?, suffix?, dir? }` | `{ true, true, none }` |
| `contentSignals` | `{ search?, aiInput?, aiTrain? }` booleans | none |
| `robots` | `{ aiBots?: "allow" \| "disallow" \| Record<bot, stance>, disallow?: string[] }` | off |
| `discovery` | boolean: Agent Skills index and ARD catalog | `true` |
| `apiCatalog` | boolean: API catalog, OpenAPI, `Link: rel="api-catalog"` | `false` |
| `llmsTxt` | boolean: you serve /llms.txt (adds `rel="describedby"`, lists it in discovery files) | `true` |
| `linkHeader` | boolean: discovery `Link` headers on HTML pages | `true` |
| `serveMarkdownToBots` | user-agent substrings that get markdown without asking | `[]` |
| `cacheTtl` | seconds the server keeps converted markdown and generated files in memory (`0` turns it off) | `60` |
| `preview` | boolean: serve `/agent-ready/.preview` | on in development |

## How it works

- `withAgent` adds `beforeFiles` rewrites. Markdown requests (`.md` suffix, or an `Accept` header that prefers `text/markdown`) and the generated files go to one internal route. Your pages and your own rewrites are untouched.
- The route fetches the page's HTML from the same origin, extracts the main content with Mozilla Readability and converts it with Turndown (tables, code blocks with language, absolute links). Navigation, footers and cookie banners are dropped.
- `Accept` q-values are respected: `text/markdown;q=0` or `text/html` ranked higher gets HTML.
- Results are cached in memory for `cacheTtl` seconds (LRU, 500 entries, keyed by path, query and `Accept-Language`), and concurrent requests for the same file share one generation. On the example app a cached markdown page answers in 2.5 to 4 ms; an uncached conversion takes 7 to 22 ms. Every response has a `Server-Timing` header.
- The internal fetch sends no cookies or auth headers, so a signed-in visitor's private data never ends up in markdown or in the cache.
- It works with `basePath`, function configs and your existing rewrites and headers.

## Agent-readiness scores

Tested on the example app with the independent [agent-readiness CLI](https://www.npmjs.com/package/agent-readiness-cli) (v0.4.0), which implements the same checks as Cloudflare's isitagentready.com:

- **Content site: 93/100 (A).** It passes markdown negotiation, the `.md` mirror, llms.txt, sitemap.md, JSON-LD, Content Signals, AI bot rules, Agent Skills, the ARD catalog and agent-friendly 404s.
- **Full mode: 74/100.** The remaining failures are an MCP server card, OAuth metadata, an A2A agent card and Web Bot Auth keys. agent-ready does not fake them: publish them only when your site really runs those services.

One check depends on your pages, not on agent-ready: the text-to-HTML ratio. Next.js App Router pages carry their hydration data inline, often more than half of the HTML, so short pages can fall under the 15% threshold. Pages with more text pass.

## Check any site

```bash
npx agent-ready check https://your-site.com/pricing
npx agent-ready check https://your-site.com --json --min 80   # for CI
```

It runs 12 weighted checks and tells you how to fix each lost point:

| Check | Points |
| --- | --- |
| Markdown via `Accept: text/markdown` | 20 |
| `/llms.txt` with a title and links | 15 |
| Markdown via `.md` URL | 10 |
| robots.txt allows the main AI crawlers | 10 |
| JSON-LD structured data | 8 |
| Content is server-rendered (needs Playwright, skipped otherwise) | 8 |
| Markdown responses send `Vary: Accept` and a canonical `Link` | 5 |
| Content Signal in robots.txt or headers | 5 |
| `/sitemap.xml` or `/sitemap.md` | 5 |
| Unknown URLs return a real 404 | 5 |
| Agent Skills discovery index | 5 |
| Markdown alternate link on the HTML page | 4 |

Exit codes: `0` ok, `1` below `--min`, `2` the URL could not be fetched.

## FAQ

**Is this cloaking?** No. Markdown is made from the same HTML everyone gets. By default the version is chosen by the `Accept` header or the `.md` URL, never by user agent, so Googlebot always gets HTML. Markdown responses send `rel="canonical"` to the HTML page.

**Does it work on Vercel?** Yes. The markdown route is a normal route handler, and responses use `s-maxage` so the CDN caches them. Hand-written files in `markdown.dir` are included in the deployment through `outputFileTracingIncludes`.

**Dynamic pages?** Yes. The route renders the page through your app, so anything your app serves can be converted.

**Client-only pages?** Pages that render their content only in the browser produce almost empty markdown, because there is no content in the HTML. `agent-ready check` flags them. Render the content on the server, or hand-write the markdown with `markdown.dir`.

## Roadmap

- Build-time markdown for static pages (no conversion at request time).
- `agent-ready check --crawl` to score every page in the sitemap.
- v0.2: WebMCP. Turn server actions into tools agents can call: `agentTool(action, { description, schema })`.
- Adapters for Astro, Remix and plain Node.

## License

MIT
