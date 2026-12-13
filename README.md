# agent-ready

Make your website readable by AI agents. One command for Next.js, one line for Express or any Node.js server.

```bash
npx agent-ready init
```

Every page gets a clean markdown version for agents, made from the same HTML people see. You also get `llms.txt`, AI crawler rules in `robots.txt`, Content Signals, a read-only MCP server, and the discovery files agent-readiness scanners look for. Nothing to write by hand.

```bash
curl https://your-site.com/pricing                            # HTML, as always
curl -H "Accept: text/markdown" https://your-site.com/pricing  # clean markdown
curl https://your-site.com/pricing.md                          # same markdown
curl https://your-site.com/llms.txt                            # generated from your sitemap
```

## What you get

Everything is on by default. Each feature can be turned off.

| | Where |
| --- | --- |
| Markdown for every page | `Accept: text/markdown` on any URL, or `/page.md` (`/index.md` for the home page) |
| llms.txt and llms-full.txt, generated from your sitemap | `/llms.txt`, `/llms-full.txt` |
| robots.txt with explicit rules for 15 AI crawlers and a Content-Signal line | `/robots.txt` |
| Content Signals (`search`, `ai-input`, `ai-train`) | robots.txt and a `Content-Signal` header |
| Read-only MCP server: agents can list, search and read your pages | `/mcp`, card at `/.well-known/mcp/server-card.json` |
| Markdown sitemap | `/sitemap.md` |
| Agent Skills index with a generated "how to read this site" skill | `/.well-known/agent-skills/index.json` |
| ARD catalog, RFC 9727 API catalog, OpenAPI | `/.well-known/ard.json`, `/.well-known/api-catalog`, `/.well-known/openapi.json` |
| Discovery `Link` headers on every page | `rel="alternate"`, `rel="describedby"`, `rel="api-catalog"` |
| Hand-written markdown for chosen pages, with drift checks | `markdown.dir` + `npx agent-ready pages` |
| Preview of what agents get, next to each page | `/agent-ready/.preview` (development) |
| Readiness check for any URL | `npx agent-ready check <url>` |

If your project already has its own `robots.txt`, `llms.txt` or `/mcp` route, agent-ready finds it and leaves it alone.

## Setup

### Next.js (App Router)

```bash
npx agent-ready init
```

It shows the diff and asks first. It installs the package, wraps `next.config` and adds one file:

```ts
// next.config.ts
import { withAgent } from "agent-ready/next";

export default withAgent(nextConfig, {
  siteUrl: "https://your-site.com",
  // How AI may use your content (https://contentsignals.org).
  contentSignals: { search: true, aiInput: true },
});
```

```ts
// app/agent-ready/[[...path]]/route.ts
export { GET, POST, OPTIONS } from "agent-ready/next/route";
```

For scripts and coding agents: `npx agent-ready init --yes --site-url https://your-site.com` runs without questions.

### Express and other Node.js servers

```bash
npm install agent-ready
```

```ts
import express from "express";
import { agentReady } from "agent-ready/node";

const app = express();
app.use(agentReady({ siteUrl: "https://your-site.com" }));
// ...your routes
```

Put it before the routes that render your pages. It works with Connect-style middleware (Express, Polka, Fastify via `@fastify/middie`) and plain `http`:

```ts
const agent = agentReady({ siteUrl: "https://your-site.com" });
createServer((req, res) => agent(req, res, () => yourHandler(req, res)));
```

### Let your coding agent do it

agent-ready ships a skill that tells coding agents (Claude Code, Cursor, Codex and others) how to set it up and use it:

```bash
npx agent-ready skill   # writes .claude/skills/agent-ready/SKILL.md
```

Then ask your agent to "make this site agent-ready". The skill is also in this repo at [`skills/agent-ready/SKILL.md`](skills/agent-ready/SKILL.md).

## Dual pages: HTML for people, markdown for agents

Each page has two versions. Markdown is converted from your HTML automatically. For pages where you want to control what agents read (pricing, docs landing pages), write it yourself:

```bash
npx agent-ready pages http://localhost:3000 --only /pricing   # exports agent/pricing.md
```

```ts
withAgent(nextConfig, { siteUrl: "https://your-site.com", markdown: { dir: "agent" } });
```

Edit `agent/pricing.md` and the site serves it instead of the converted version (`X-Markdown-Source: hand-written`). Pages without a file keep the converted markdown.

Each exported file records a hash of the converted page. Add this to CI:

```bash
npx agent-ready pages https://your-site.com --check   # exit 1 if an HTML page changed after you exported it
```

A price change on the HTML page then fails the build until the markdown is updated too. Agents should get the same facts people do.

## Options

Only `siteUrl` is required.

| Option | Default | |
| --- | --- | --- |
| `siteUrl` | | Your public URL. Used for canonical links and generated files. |
| `siteName` | the host | Title of llms.txt, the skill and the MCP server. |
| `exclude` | `[]` | Globs that never get markdown or MCP access: `["/dashboard/**", "/account/**"]`. `*` is one segment, `**` any depth. `/api/**` and `/_next/**` are always excluded. |
| `markdown` | `{ negotiation: true, suffix: true }` | `dir: "agent"` turns on hand-written pages. |
| `contentSignals` | `{ search: true, aiInput: true }` | Add `aiTrain: true \| false` for training. `false` sends no signal. |
| `robots` | on, unless you have your own | `{ aiBots: "allow" \| "disallow" \| { GPTBot: "disallow" }, disallow: ["/private"] }` or `false`. |
| `llmsTxt` | on, unless you have your own | `{ title, description, routes, fullLimit }` or `false`. The description defaults to your home page's. |
| `mcp` | `/mcp`, unless you have that route | `{ path: "/agent/mcp" }` or `false`. |
| `apiCatalog` | `true` | API catalog, OpenAPI and `Link: rel="api-catalog"`. |
| `discovery` | `true` | Agent Skills index and ARD catalog. |
| `linkHeader` | `true` | Discovery `Link` headers on HTML pages. |
| `preview` | development only | `/agent-ready/.preview`. |
| `cacheTtl` | `60` | Seconds converted markdown and generated files stay in memory. `0` turns it off. |
| `internalOrigin` | the request origin | Where the server fetches its own pages. Also `AGENT_READY_INTERNAL_ORIGIN`. |
| `serveMarkdownToBots` | `[]` | User-agent substrings that get markdown without asking. Off by default: switching on user agent can look like cloaking. |

## The MCP server

`/mcp` is a stateless, read-only [Model Context Protocol](https://modelcontextprotocol.io) server over Streamable HTTP, with no auth. It has three tools:

- `list_pages`: every public page with its URL.
- `search_pages`: full-text search with snippets.
- `read_page`: one page as markdown.

It only reads pages your sitemap lists, through the same `exclude` rules, so it exposes nothing your site doesn't already publish. Connect it from any MCP client:

```bash
claude mcp add --transport http your-site https://your-site.com/mcp
```

## Check any site

```bash
npx agent-ready check https://your-site.com/pricing
npx agent-ready check https://your-site.com --json --min 80   # for CI
```

It runs 12 weighted checks and tells you how to fix each lost point.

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

## Agent-readiness scores

The example app (`examples/next-app`) was tested with the independent [agent-readiness CLI](https://www.npmjs.com/package/agent-readiness-cli) v0.4.0, which runs the same checks as Cloudflare's isitagentready.com:

- **Content site: 93/100 (A).** Passes markdown negotiation, the `.md` mirror, llms.txt, sitemap, JSON-LD, Content Signals, AI bot rules, Agent Skills, the ARD catalog and agent-friendly 404s.
- **Full mode: 76/100.** Also passes the MCP server card, MCP `initialize` and `server/discover`, the API catalog and OpenAPI. The remaining failures are OAuth metadata, an A2A agent card and Web Bot Auth keys. agent-ready doesn't fake them: publish them only if your site really runs those services.

One check depends on your pages, not on agent-ready: the text-to-HTML ratio must be above 15%. Next.js App Router pages carry their hydration data inline, often more than half of the HTML, so short pages can fall below it. Pages with more text pass.

## How it works

- `withAgent` adds `beforeFiles` rewrites. Markdown requests (`.md`, or an `Accept` header that prefers `text/markdown`) and the generated files go to one internal route. Your pages and your own rewrites are untouched.
- The route fetches the page's HTML from the same server, extracts the main content with Mozilla Readability and converts it with Turndown (tables, code blocks with language, absolute links). Navigation, footers and cookie banners are dropped.
- `Accept` q-values are respected: `text/markdown;q=0`, or `text/html` ranked higher, gets HTML.
- Results are cached in memory for `cacheTtl` seconds (LRU, 500 entries), and concurrent requests for the same page share one render. A cached page answers in 2.5 to 4 ms on the example app; an uncached conversion takes 7 to 22 ms. Responses carry `ETag` (repeat requests get `304`) and `Server-Timing`.
- The internal fetch sends no cookies or auth headers, so a signed-in visitor's private data never ends up in markdown or in the cache. Pages larger than 5 MB are not converted. The internal route can't be requested directly, only through the rewrites.
- With a `basePath`, generated files are served under it (`/docs/robots.txt`). Serve or forward the root files from whatever handles your domain root.

## FAQ

**Is this cloaking?** No. Markdown is made from the same HTML everyone gets. The version is chosen by the `Accept` header or the `.md` URL, never by user agent (unless you opt in), so Googlebot always gets HTML. Markdown responses send `rel="canonical"` to the HTML page.

**Does it work on Vercel?** Yes. The route is a normal route handler, responses use `s-maxage` so the CDN caches them, and hand-written files are included through `outputFileTracingIncludes`.

**Pages behind a login or a proxy rule?** Add them to `exclude`. The server fetches pages from itself, so path rules in a proxy in front of it (basic auth on `/admin`, say) don't apply to that fetch.

**Client-only pages?** Pages that render their content only in the browser produce almost empty markdown. `agent-ready check` and the preview flag them. Render the content on the server, or hand-write the markdown.

## Roadmap

- Build-time markdown for static pages.
- `agent-ready check --crawl` to score every page in the sitemap.
- WebMCP: turn server actions into tools agents can call in the browser.

## License

MIT
