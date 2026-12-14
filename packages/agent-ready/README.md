<p align="center">
  <a href="https://github.com/Aayan15728/agent-ready-sdk">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Aayan15728/agent-ready-sdk/main/.github/assets/banner-dark.png" />
      <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/Aayan15728/agent-ready-sdk/main/.github/assets/banner-light.png" />
      <img alt="agent-ready: your website, readable by AI agents. Markdown for every page, llms.txt, robots.txt, sitemaps and an MCP server." src="https://raw.githubusercontent.com/Aayan15728/agent-ready-sdk/main/.github/assets/banner-light.png" width="100%" />
    </picture>
  </a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@aayan91/agent-ready"><img alt="npm" src="https://img.shields.io/npm/v/@aayan91/agent-ready?style=flat&color=0A0A0A&labelColor=0A0A0A&label=npm" /></a>
  <a href="https://github.com/Aayan15728/agent-ready-sdk/stargazers"><img alt="GitHub stars" src="https://img.shields.io/github/stars/Aayan15728/agent-ready-sdk?style=flat&color=0A0A0A&labelColor=0A0A0A" /></a>
  <a href="./LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-0A0A0A?style=flat&labelColor=0A0A0A" /></a>
  <a href="https://x.com/AayanShips"><img alt="Follow @AayanShips on X" src="https://img.shields.io/badge/follow-@AayanShips-0A0A0A?style=flat&logo=x&labelColor=0A0A0A" /></a>
</p>

<p align="center">
  <a href="#quickstart">Quickstart</a> ·
  <a href="#audit-any-site">Audit</a> ·
  <a href="#audit-after-every-commit">Commit audit</a> ·
  <a href="#options">Options</a> ·
  <a href="#let-your-coding-agent-do-it">Agent skill</a> ·
  <a href="#how-it-compares">Compare</a>
</p>

**agent-ready** makes your website readable by AI agents. Every page gets a clean markdown version for agents, made from the same HTML people see, and your site starts serving the files agents and agent-readiness scanners look for. One command for Next.js, one line for Express. Nothing to write by hand, and nothing goes stale.

```bash
npx @aayan91/agent-ready init
```

```bash
curl https://your-site.com/pricing                              # HTML, as always
curl -H "Accept: text/markdown" https://your-site.com/pricing   # clean markdown
curl https://your-site.com/pricing.md                           # same markdown
curl https://your-site.com/llms.txt                             # generated from your pages
```

- **Markdown for every page**, through `Accept: text/markdown` or a `.md` URL, with frontmatter, canonical links and token counts
- **llms.txt and llms-full.txt**, generated from your sitemap and kept current
- **robots.txt** with rules for 15 AI crawlers and [Content Signals](https://contentsignals.org) for search, AI answers and training
- **Agent-friendly sitemaps**: `sitemap.md` grouped by section with descriptions, and a `sitemap.xml` if you have none
- **A read-only MCP server**, so agents can list, search and read your pages as tools
- **Discovery files** scanners check: Agent Skills index, ARD catalog, RFC 9727 API catalog, OpenAPI, MCP server card
- **An audit** that scores any URL and says what failed, why, which file to change and how
- **A code audit after every commit**: a git hook prints your score, the change and the next fix, before you deploy
- **A skill** so Claude Code, Cursor or Codex can set all of it up for you

Everything is on by default, everything can be turned off, and files your project already has (`robots.txt`, `llms.txt`, `sitemap.xml`, `/mcp`) are left alone.

## Quickstart

### Next.js (App Router)

```bash
npx @aayan91/agent-ready init
```

It shows a diff and asks first, then installs the package, wraps `next.config` and adds one file:

```ts
// next.config.ts
import { withAgent } from "@aayan91/agent-ready/next";

export default withAgent(nextConfig, {
  siteUrl: "https://your-site.com",
  // How AI may use your content (https://contentsignals.org).
  contentSignals: { search: true, aiInput: true },
});
```

```ts
// app/agent-ready/[[...path]]/route.ts
export { GET, POST, OPTIONS } from "@aayan91/agent-ready/next/route";
```

In scripts and CI: `npx @aayan91/agent-ready init --yes --site-url https://your-site.com`. Add `--no-robots` or `--no-sitemap` to skip those files.

`init` also adds a git post-commit hook, so every commit shows your score ([below](#audit-after-every-commit)). `--no-hooks` skips it.

### Express and other Node.js servers

```bash
npm install @aayan91/agent-ready
```

```ts
import express from "express";
import { agentReady } from "@aayan91/agent-ready/node";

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

```bash
npx @aayan91/agent-ready skill                       # writes .claude/skills/agent-ready/SKILL.md
npx skills add Aayan15728/agent-ready-sdk   # or install it with the skills CLI
```

Then ask your agent to *"make this site agent-ready"*. The [skill](skills/agent-ready/SKILL.md) takes it through six steps: measure a baseline with `check --report`, ask you only what it can't find out (production URL, private pages, AI training), run `init`, configure, fix what `check` lists file by file, and report the score before and after. It also knows the gotchas that break setups: auth proxies, a localhost `siteUrl` in production, CDNs that drop `Vary`.

## Audit any site

```bash
npx @aayan91/agent-ready check https://your-site.com                  # run it from your project folder
npx @aayan91/agent-ready check https://your-site.com --report         # also write .agent-ready/report.md
npx @aayan91/agent-ready check https://your-site.com --json --min 80  # for CI
```

<p align="center"><img alt="agent-ready check output: a score out of 100 and a Fix first list where every item says what failed, why, where and how" src="https://raw.githubusercontent.com/Aayan15728/agent-ready-sdk/main/.github/assets/audit.png" width="100%" /></p>

`check` scores a URL from 0 to 100 and lists every lost point, biggest gain first. Each item says **what** failed, **why** it matters to agents, **where** the fix goes and **how**, with a snippet. Run it from your project folder (or pass `--cwd`) and *where* names your real files: `next.config.ts`, `src/app/layout.tsx`, `public/robots.txt`, `server.ts`. If agent-ready is set up but the live site still fails, it tells you the site probably isn't running that code yet.

`--report` writes `report.md` (the full audit, for you or your coding agent), `scores.json` (versioned, for CI) and `badge.svg` to `.agent-ready/`. The next run compares with the last one: `Since last report 62 → 93 (+31)`.

<details>
<summary><b>The 13 checks and their weights</b></summary>

| Check | Points |
| --- | --- |
| Markdown via `Accept: text/markdown` | 18 |
| `/llms.txt` with a title and links | 14 |
| Markdown via `.md` URL | 9 |
| robots.txt allows the main AI crawlers | 9 |
| Sitemap: valid, listed in robots.txt, and its URLs load (3 sampled) | 8 |
| JSON-LD structured data | 7 |
| Content is server-rendered (needs Playwright, skipped otherwise) | 7 |
| MCP server card and an endpoint that answers `initialize` | 6 |
| Markdown responses send `Vary: Accept` and a canonical `Link` | 5 |
| Content Signal in robots.txt or headers | 5 |
| Unknown URLs return a real 404 | 4 |
| Agent Skills discovery index | 4 |
| Markdown alternate link on the HTML page | 4 |

Exit codes: `0` ok, `1` below `--min`, `2` the URL could not be fetched.

</details>

## Audit after every commit

`check` needs a running site. `audit` reads your code, so it catches problems before you deploy:

```bash
npx @aayan91/agent-ready audit            # the code audit, plus live checks if localhost:3000 answers
npx @aayan91/agent-ready hooks install    # run it after every commit (init does this for you)
```

After each commit you get a few lines, never a blocked commit:

```
agent-ready  code 67/100 (+7)  ·  live 91/100 (no change) localhost:3000
  +15  Private pages excluded: not excluded: /settings/billing → next.config.ts
  +10  Page descriptions: 3/7 pages have their own description → app/pricing/page.tsx
   +5  404 page: 1 dynamic page never calls notFound() → app/blog/[slug]/page.tsx
  details and fixes: npx @aayan91/agent-ready audit
```

| Code check | Points | Catches |
| --- | --- | --- |
| agent-ready is set up | 25 | `withAgent()` in `next.config`, the route file exporting `POST` (Node: `agentReady()` in your server) |
| Private pages excluded | 15 | `/dashboard`, `/settings`, `/admin`, `/checkout`... pages missing from `exclude` (route groups handled) |
| Pages render on the server | 15 | `"use client"` pages, whose markdown comes out empty |
| Production siteUrl | 10 | A `localhost` siteUrl, or an env var no production env file sets |
| Page descriptions | 10 | Pages without `metadata.description`, which llms.txt and sitemap.md use |
| JSON-LD structured data | 10 | No `application/ld+json` anywhere in the app or components |
| Sitemap | 10 | No `app/sitemap.ts` (the generated one, from a crawl, gets 7) |
| 404 page | 5 | No `not-found.tsx`, dynamic pages that never call `notFound()` |

The full `audit` lists every fix with what, why, where and how. If the code is set up but your dev server answers without it, it tells you to restart the server instead of listing every check. The last scores live in `.git/agent-ready/`, so the hook never touches your working tree. It works with Husky (`.husky/post-commit`) and keeps whatever your hook already runs. `--json` and `--min 80` make it a CI gate. Remove the hook with `npx @aayan91/agent-ready hooks uninstall`.

## Dual pages: HTML for people, markdown for agents

Each page has two versions. Markdown is converted from your HTML automatically. For pages where you want to control what agents read (pricing, docs landing pages), write it yourself:

```bash
npx @aayan91/agent-ready pages http://localhost:3000 --only /pricing   # exports agent/pricing.md
```

```ts
withAgent(nextConfig, { siteUrl: "https://your-site.com", markdown: { dir: "agent" } });
```

Edit `agent/pricing.md` and the site serves it instead of the converted version (`X-Markdown-Source: hand-written`). Pages without a file keep the converted markdown.

Each exported file records a hash of the converted page. Add this to CI:

```bash
npx @aayan91/agent-ready pages https://your-site.com --check   # exit 1 if an HTML page changed after you exported it
```

A price change on the HTML page then fails the build until the markdown is updated too. Agents should get the same facts people do.

## Turn off what you don't want

```ts
withAgent(nextConfig, {
  siteUrl: "https://your-site.com",
  robots: false,    // no robots.txt
  sitemap: false,   // no sitemap.xml or sitemap.md ({ xml: false } or { markdown: false } for one)
  llmsTxt: false,   // no llms.txt or llms-full.txt
  mcp: false,       // no MCP server
});
```

## The MCP server

`/mcp` is a stateless, read-only [Model Context Protocol](https://modelcontextprotocol.io) server over Streamable HTTP, with no auth. It has three tools:

- `list_pages`: every public page with its URL.
- `search_pages`: full-text search with snippets.
- `read_page`: one page as markdown.

It only reads pages your sitemap lists, through the same `exclude` rules, so it exposes nothing your site doesn't already publish. Connect it from any MCP client:

```bash
claude mcp add --transport http your-site https://your-site.com/mcp
```

## Options

Only `siteUrl` is required.

<details>
<summary><b>All options</b></summary>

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
| `sitemap` | on | `/sitemap.xml` built by following links from your home page (up to 200 pages) when you have no sitemap, and `/sitemap.md`. `false` turns both off; `{ xml: false }` or `{ markdown: false }` turns off one. Your own sitemap.xml is always kept. |
| `apiCatalog` | `true` | API catalog, OpenAPI and `Link: rel="api-catalog"`. |
| `discovery` | `true` | Agent Skills index and ARD catalog. |
| `linkHeader` | `true` | Discovery `Link` headers on HTML pages. |
| `preview` | development only | `/agent-ready/.preview`. |
| `cacheTtl` | `60` | Seconds converted markdown and generated files stay in memory. `0` turns it off. |
| `internalOrigin` | the request origin | Where the server fetches its own pages. Also `AGENT_READY_INTERNAL_ORIGIN`. |
| `serveMarkdownToBots` | `[]` | User-agent substrings that get markdown without asking. Off by default: switching on user agent can look like cloaking. |

</details>

## How it compares

Most agent-readiness projects either **scan** a site or **tell a coding agent** what to write. agent-ready is a library that serves everything itself, so it keeps working as pages change, and it comes with the audit and a skill too.

| | agent-ready | [agent-ready-sdk](https://github.com/mlava/agent-ready-sdk) | [agent-ready-skill](https://github.com/RisorseArtificiali/agent-ready-skill) | [agent-ready-geo](https://github.com/ilang-ai/agent-ready-geo) | [agent-readiness-cli](https://github.com/itaides/agent-readiness) |
| --- | --- | --- | --- | --- | --- |
| What it is | Library + CLI + skill | Client for a hosted scan API | Skills that grade a **codebase** for coding agents (AGENTS.md, tests, CI) | Skill: your agent writes the files | Scanner |
| Serves markdown for every page | ✅ from your real HTML | ❌ | ❌ (different goal) | Agent writes it per stack | ❌ |
| llms.txt / llms-full.txt | ✅ generated, stays current | ❌ | ❌ | Written once | Checks it |
| robots.txt, Content Signals, sitemap.md, sitemap.xml | ✅ generated | ❌ | ❌ | Written once | Checks them |
| MCP server (list, search, read pages) | ✅ built in | ❌ | ❌ | Agent builds one | Checks it |
| Audit with what / why / where / how | ✅ names your files | Fix hints per check | ✅ for repo readiness | — | Fix + verify command per check |
| Works on localhost and in CI, no account | ✅ | ❌ API key | ✅ | ✅ | ✅ |
| Report files, badge, run-to-run diff | ✅ | ❌ | ✅ | ❌ | JSON, HTML, markdown reports |
| Audits your code before deploy, after every commit | ✅ git hook | ❌ | ✅ repo readiness | ❌ | ❌ |
| Setup | `npx @aayan91/agent-ready init` | API key + code | Install skill | Install skill, agent edits code | `npx` |

The scanner and the codebase skills are good companions: use agent-readiness-cli for its 140+ extra checks, and agent-ready-skill to get your repo ready for coding agents. agent-ready is the part that makes the site itself pass.

<details>
<summary><b>Compared with other agent-readiness skills</b></summary>

Most skills in this space are instructions: your coding agent reads them and writes llms.txt, robots.txt and the rest by hand, once. The agent-ready skill installs a library that serves those files and keeps them current, then uses `check` to prove the result.

| Skill | What your agent does with it | Files stay current as pages change | Audit built in | Stacks |
| --- | --- | --- | --- | --- |
| **agent-ready** (this repo) | Runs `init`, configures, fixes what `check` lists, reports before/after | ✅ served by the library | ✅ local, what/why/where/how, report + diff | Next.js, Express/Node; audit for any site |
| [agent-ready-geo](https://github.com/ilang-ai/agent-ready-geo) | Probes the live score, then writes every capability for your stack, up to OAuth, DNS-AID and WebMCP | ❌ written once | Python probe scripts | Any |
| [agent-readiness-skill](https://github.com/n1khy/agent-readiness-skill) | Writes discovery, auth, bot-verification and commerce files from templates | ❌ | Shell checks | Any |
| [is-ai-native](https://github.com/webmaxru/agent-ready-check) | Calls a scanner (113 checks) and turns findings into fix prompts | — (scan only) | ✅ hosted API, MCP or CLI | Any |
| [super-geo-agent-readiness](https://github.com/fseixas/super-geo-agent-readiness) | Advises on GEO content and agent readiness | ❌ | Advisory | Any |
| [claude-seo](https://github.com/AgriciDaniel/claude-seo) `seo-geo` | Audits content for AI Overviews and answer engines, part of a large SEO suite | ❌ | ✅ SEO-focused | Any |
| [llms-txt-architect](https://github.com/alissonlinneker/llms-txt-architect-skill), [llms-txt](https://github.com/johnericforte/claude-skill-llms-txt) | Write and validate the llms.txt family | ❌ written once | llms.txt only | Any |
| [react-seo-skills](https://github.com/daniel-amekpoagbe/react-seo-skills) | SEO metadata, JSON-LD, sitemap, robots, optional llms.txt | ❌ | SEO audit mode | Next.js, React |
| [agent-ready-skill](https://github.com/RisorseArtificiali/agent-ready-skill) | Grades your **repository** for coding agents (AGENTS.md, tests, CI) | — | ✅ repo readiness | Any repo |

They pair well. agent-ready doesn't write OAuth, A2A, Web Bot Auth or payment files: if your site really runs those services, agent-ready-geo or agent-readiness-skill cover them. For content and citation work, use an SEO/GEO skill. For your repo, agent-ready-skill.

</details>

## Scanner results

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

<details>
<summary><b>Is this cloaking?</b></summary>

No. Markdown is made from the same HTML everyone gets. The version is chosen by the `Accept` header or the `.md` URL, never by user agent (unless you opt in), so Googlebot always gets HTML. Markdown responses send `rel="canonical"` to the HTML page.

</details>

<details>
<summary><b>Does it work on Vercel?</b></summary>

Yes. The route is a normal route handler, responses use `s-maxage` so the CDN caches them, and hand-written files are included through `outputFileTracingIncludes`.

</details>

<details>
<summary><b>Pages behind a login or a proxy rule?</b></summary>

Add them to `exclude`. The server fetches pages from itself, so path rules in a proxy in front of it (basic auth on `/admin`, say) don't apply to that fetch.

</details>

<details>
<summary><b>Client-only pages?</b></summary>

Pages that render their content only in the browser produce almost empty markdown. `agent-ready check` and the preview flag them. Render the content on the server, or hand-write the markdown.

</details>

## Roadmap

- Build-time markdown for static pages.
- `agent-ready check --crawl` to score every page in the sitemap (today it samples three).
- WebMCP: turn server actions into tools agents can call in the browser.

## Contributing

Issues and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md): every change needs a test, and anything agents or scanners see also needs an end-to-end check.

<p align="center"><sub><a href="./LICENSE">MIT License</a> · Built by <a href="https://x.com/AayanShips">@AayanShips</a></sub></p>
