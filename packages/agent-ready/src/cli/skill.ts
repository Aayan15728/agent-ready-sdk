/**
 * The implementation skill: instructions a coding agent (Claude Code, Cursor, Codex...) follows to add
 * agent-ready to a project. `agent-ready skill` writes it to .claude/skills/agent-ready/SKILL.md.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { createColors, type CliIo } from "./io.js";

export const SKILL_MD = `---
name: agent-ready
description: Make a website readable by AI agents with the agent-ready SDK (Next.js App Router, Express or any Node.js server) and audit it - markdown version of every page (Accept text/markdown and .md URLs), generated llms.txt, robots.txt AI crawler rules, Content Signals, agent-friendly sitemap.xml and sitemap.md, Agent Skills index and a read-only MCP server. Use when asked to make a site agent-ready, AI-friendly or LLM-readable, add llms.txt, markdown for agents or AI crawler rules, audit a site for AI agents, or raise an agent-readiness score (Cloudflare isitagentready.com, Lighthouse agentic browsing). Not for keyword research or AI-search ranking advice.
---

# Make a site agent-ready

agent-ready is a library, not a set of files to write: it serves every agent-facing file itself and keeps
them in step with the site. Every page gets a markdown twin made from the same HTML people see, plus
llms.txt, llms-full.txt, robots.txt with AI crawler rules, Content Signals, sitemap.xml (if the site has
none) and sitemap.md, an Agent Skills index, ARD and API catalogs and a read-only MCP server. Its \`check\`
command audits any URL and says what failed, why, where (which file in this project) and how to fix it.

## 1. Measure first

If the site is live, take a baseline from the project folder so you can show a before and after:

\`\`\`bash
npx @aayan91/agent-ready@latest check https://THEIR-DOMAIN --report
\`\`\`

This writes \`.agent-ready/report.md\`, \`scores.json\` and \`badge.svg\`. The next \`--report\` run compares with it.

Also take the code baseline. It needs no running site and finds what a live scan can't see coming: private
pages missing from \`exclude\`, \`"use client"\` pages, a localhost siteUrl, pages without a description,
dynamic pages that never call \`notFound()\`:

\`\`\`bash
npx @aayan91/agent-ready@latest audit --no-live
\`\`\`

## 2. Ask only what you can't find out

Read package.json, next.config and the app folder first. Then ask the user, in one message, only for what
is still unknown:

- The production URL (check package.json \`homepage\`, env files and the README before asking).
- Private pages that must never get a markdown version: dashboards, account, admin, checkout, anything
  behind sign-in.
- May AI models train on their content? (\`contentSignals.aiTrain\`: true, false, or leave unstated.)
- If the project already has its own robots.txt or sitemap: keep theirs, or let agent-ready generate them?
  agent-ready never overrides a robots.txt or sitemap the project already serves.

## 3. Set it up

### Next.js (App Router)

\`\`\`bash
npx @aayan91/agent-ready@latest init --yes --site-url https://THEIR-DOMAIN
\`\`\`

It installs the package, wraps next.config with \`withAgent()\` and creates one file,
\`app/agent-ready/[[...path]]/route.ts\` (or under \`src/app\`). Add \`--no-robots\` or \`--no-sitemap\` if the user
doesn't want those generated, \`--no-hooks\` if they don't want the post-commit audit hook. Without a known URL,
omit \`--site-url\`: the config reads \`NEXT_PUBLIC_SITE_URL\`.

If init can't edit next.config (a function config, say), wrap it by hand and create the route file:

\`\`\`ts
// next.config.ts
import { withAgent } from "@aayan91/agent-ready/next";
export default withAgent(nextConfig, { siteUrl: "https://THEIR-DOMAIN" });

// app/agent-ready/[[...path]]/route.ts, exactly:
export { GET, POST, OPTIONS } from "@aayan91/agent-ready/next/route";
\`\`\`

### Express / any Node.js server

\`\`\`bash
npm install @aayan91/agent-ready
\`\`\`

\`\`\`ts
import { agentReady } from "@aayan91/agent-ready/node";
app.use(agentReady({ siteUrl: "https://THEIR-DOMAIN", exclude: ["/admin/**"] }));
\`\`\`

Register it before the routes that render HTML and before static file middleware. Plain \`http\`:
\`const mw = agentReady({...}); createServer((req, res) => mw(req, res, () => handler(req, res)))\`.

### Other stacks (Astro, Vite SPA, static hosting, PHP...)

The SDK doesn't run there. Still run \`npx @aayan91/agent-ready check <url>\`: its Why/How for each check is
stack-neutral, and you implement the files by hand. If a Node server (Express) serves the built site, use
the Node adapter.

## 4. Configure

Apply the answers from step 2. Only \`siteUrl\` is required.

| Option | Default | Notes |
| --- | --- | --- |
| \`siteUrl\` | required | Public origin, used for canonical links and generated files. |
| \`siteName\` | host | Title of llms.txt, the skill and the MCP server. |
| \`exclude\` | \`[]\` | Globs that never get markdown or MCP access. \`*\` one segment, \`**\` any depth. \`/api/**\`, \`/_next/**\` always excluded. |
| \`contentSignals\` | \`{ search: true, aiInput: true }\` | Add \`aiTrain\` only with the user's answer. \`false\` sends none. |
| \`robots\` | on unless the project has its own | \`{ aiBots: "allow" \\| "disallow" \\| { GPTBot: "disallow" }, disallow: ["/private"] }\`, or \`false\`. |
| \`sitemap\` | on | \`false\`, or \`{ xml: false }\` / \`{ markdown: false }\` for one of them. A project's own sitemap.xml is always kept. |
| \`llmsTxt\` | on unless the project has its own | \`{ title, description, routes, fullLimit }\` or \`false\`. |
| \`mcp\` | \`/mcp\` unless that route exists | \`{ path }\` or \`false\`. Tools: list_pages, search_pages, read_page. |
| \`markdown\` | \`{ negotiation: true, suffix: true }\` | \`dir: "agent"\` serves hand-written \`agent/<path>.md\` files instead. |
| \`apiCatalog\`, \`discovery\`, \`linkHeader\` | \`true\` | API catalog + OpenAPI; Agent Skills + ARD; \`Link\` headers. |
| \`cacheTtl\` | \`60\` | Seconds converted markdown stays in memory. |

## 5. Verify and fix

With the dev server (or \`next start\`) running, from the project folder:

\`\`\`bash
npx @aayan91/agent-ready audit                     # code checks + live checks on localhost:3000
npx @aayan91/agent-ready check http://localhost:3000 --report
curl -H "Accept: text/markdown" http://localhost:3000/
\`\`\`

If \`audit\` says the dev server isn't running this code, restart it: it was started before the setup.

Every lost point lists What, Why, Where (a file in this project) and How (a snippet), biggest gain first.
Fix them in that order. Items marked auto-fix are handled by \`init\`; JSON-LD, server rendering and real 404s
are changes to the user's own pages. Open http://localhost:3000/agent-ready/.preview (development) to compare
each page with its markdown.

For pages whose converted markdown isn't good enough (pricing, docs landing pages), hand-write it:

\`\`\`bash
npx @aayan91/agent-ready pages http://localhost:3000 --only /pricing   # writes agent/pricing.md
\`\`\`

Set \`markdown: { dir: "agent" }\`, keep the facts identical to the HTML page, and add
\`npx @aayan91/agent-ready pages <url> --check\` to CI: it fails when the HTML page changes after the export.

## 6. Report back

Tell the user: the score before and after (from \`.agent-ready/report.md\`), the files you changed, what is
now served (\`/llms.txt\`, \`/sitemap.md\`, \`/mcp\`...), what's left that needs their decision, and how to turn
any part off. Mention that \`init\` added a git post-commit hook: every commit prints the code score and the next
fix (\`npx @aayan91/agent-ready hooks uninstall\` removes it). Suggest \`npx @aayan91/agent-ready check <url> --min 80\` in CI.

## Gotchas

- Auth in \`proxy.ts\`/\`middleware.ts\` that redirects every path also redirects agent-ready's internal page
  fetch: those pages convert to the sign-in page. Exclude them, or let the proxy skip public pages.
- A localhost \`siteUrl\` in production puts localhost links in llms.txt and robots.txt. Set
  \`NEXT_PUBLIC_SITE_URL\` in the hosting provider's environment.
- Preview deployments behind password or deployment protection fail every check: audit the public URL.
- A CDN that drops \`Vary: Accept\` can serve markdown to browsers. Keep the header, or bypass the cache for
  \`Accept: text/markdown\`.
- Pages that render their text only in the browser give empty markdown. Render on the server, or hand-write.
- With \`basePath\`, generated files live under it (\`/docs/robots.txt\`); the domain root must serve its own.
- The text-to-HTML ratio check of some scanners fails on short Next.js pages (inline hydration data). That's
  page content, not setup: more text on the page fixes it.

## Rules

- Never serve agents different facts than people get. Markdown is converted from the same HTML.
- Don't turn on \`serveMarkdownToBots\` unless the user asks: switching on user agent can look like cloaking.
- Don't delete or replace the user's robots.txt, sitemap or llms.txt without asking.
- Don't publish OAuth, A2A, Web Bot Auth, WebMCP or payment files (real or "coming soon") to raise a score
  unless the site really runs those services and the user asks.
`;

export async function writeSkill(cwd: string, dir = ".claude/skills/agent-ready"): Promise<string> {
  const file = join(cwd, dir, "SKILL.md");
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, SKILL_MD, "utf8");
  return file;
}

/** The `skill` command: writes the skill and says where. */
export async function runSkill(opts: { cwd: string; dir?: string; print?: boolean }, io: CliIo): Promise<number> {
  if (opts.print) {
    io.out(SKILL_MD);
    return 0;
  }
  const c = createColors(io.color);
  const file = await writeSkill(opts.cwd, opts.dir);
  io.out(`${c.green("✓")} wrote ${relative(opts.cwd, file) || file}\n`);
  io.out(`Coding agents that read skills (Claude Code and others) will now know how to set up and use agent-ready.\n`);
  return 0;
}
