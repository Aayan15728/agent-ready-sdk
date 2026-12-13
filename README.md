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
| Hand-written markdown for chosen pages | `markdown.dir` | off |
| llms.txt and llms-full.txt | `/llms.txt`, `/llms-full.txt` | added by `init` |
| Markdown sitemap | `/sitemap.md` | on |
| Discovery links on every page | `Link: rel="alternate"`, `rel="describedby"` | on |
| Agent Skills index (v0.2) with a generated "how to read this site" skill | `/.well-known/agent-skills/index.json` | on |
| ARD catalog of the site's agent resources | `/.well-known/ard.json` | on |
| robots.txt with explicit rules for 15 AI crawlers and agents | `/robots.txt` | off |
| Content Signals (`search`, `ai-input`, `ai-train`) | robots.txt and `Content-Signal` header | off |
| RFC 9727 API catalog + OpenAPI for the read-only markdown endpoints | `/.well-known/api-catalog`, `/.well-known/openapi.json` | off |
| Readiness check for any URL | `npx agent-ready check <url>` | |

Markdown responses carry YAML frontmatter (title, description, url), `Vary: Accept`, `Link: rel="canonical"` back to the HTML page, an `x-markdown-tokens` estimate and CDN cache headers.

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

With `dir`, a file at `agent/<path>.md` (`agent/index.md` for the home page) is served as is. Pages without a file keep the converted markdown. Keep hand-written files in sync with the HTML page: agents should get the same facts people do.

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

## How it works

- `withAgent` adds `beforeFiles` rewrites. Markdown requests (`.md` suffix, or an `Accept` header that prefers `text/markdown`) and the generated files go to one internal route. Your pages and your own rewrites are untouched.
- The route fetches the page's HTML from the same origin, extracts the main content with Mozilla Readability and converts it with Turndown (tables, code blocks with language, absolute links). Navigation, footers and cookie banners are dropped.
- `Accept` q-values are respected: `text/markdown;q=0` or `text/html` ranked higher gets HTML.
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

It checks markdown by `Accept` and by `.md`, `llms.txt`, robots.txt AI bot blocks, JSON-LD, the markdown `Link` header and how much text is server-rendered (with Playwright, if it is installed).

## FAQ

**Is this cloaking?** No. Markdown is made from the same HTML everyone gets. By default the version is chosen by the `Accept` header or the `.md` URL, never by user agent, so Googlebot always gets HTML. Markdown responses send `rel="canonical"` to the HTML page.

**Does it work on Vercel?** Yes. The markdown route is a normal route handler, and responses use `s-maxage` so the CDN caches them. Hand-written files in `markdown.dir` are included in the deployment through `outputFileTracingIncludes`.

**Dynamic pages?** Yes. The route renders the page through your app, so anything your app serves can be converted.

**Client-only pages?** Pages that render their content only in the browser produce almost empty markdown, because there is no content in the HTML. `agent-ready check` flags them. Render the content on the server, or hand-write the markdown with `markdown.dir`.

## Roadmap

- v0.2: WebMCP. Turn server actions into tools agents can call: `agentTool(action, { description, schema })`.
- Adapters for Astro, Remix and plain Node.

## License

MIT
