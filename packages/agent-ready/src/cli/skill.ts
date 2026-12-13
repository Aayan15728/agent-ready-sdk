/**
 * The implementation skill: instructions a coding agent (Claude Code, Cursor, Codex...) follows to add
 * agent-ready to a project. `agent-ready skill` writes it to .claude/skills/agent-ready/SKILL.md.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { createColors, type CliIo } from "./io.js";

export const SKILL_MD = `---
name: agent-ready
description: Make a Next.js or Node.js website readable by AI agents with the agent-ready SDK - markdown version of every page, llms.txt, robots.txt AI rules, Content Signals, Agent Skills, MCP server. Use when asked to make a site agent-ready, AI-friendly, LLM-readable, add llms.txt or markdown pages, or improve an agent-readiness score (Cloudflare isitagentready.com).
---

# Set up agent-ready

agent-ready gives every page a markdown twin for agents, made from the same HTML people see, and generates
llms.txt, llms-full.txt, robots.txt with AI crawler rules, Content Signals, sitemap.md, an Agent Skills index,
an ARD catalog, an API catalog and a read-only MCP server. Defaults are chosen to pass agent-readiness scanners.

## Next.js (App Router)

1. Run, from the app's root (the folder with package.json and next.config):

   \`\`\`bash
   npx agent-ready@latest init --yes --site-url https://THEIR-DOMAIN
   \`\`\`

   It installs the package, wraps next.config with \`withAgent()\` and creates one file,
   \`app/agent-ready/[[...path]]/route.ts\`. Use the real production URL; if you don't know it, omit
   \`--site-url\` and the config reads \`NEXT_PUBLIC_SITE_URL\`.
   If init says it could not edit next.config, wrap it by hand:

   \`\`\`ts
   import { withAgent } from "agent-ready/next";
   export default withAgent(nextConfig, { siteUrl: "https://THEIR-DOMAIN" });
   \`\`\`

   and create \`app/agent-ready/[[...path]]/route.ts\` (or \`src/app/...\`) containing exactly:

   \`\`\`ts
   export { GET, POST, OPTIONS } from "agent-ready/next/route";
   \`\`\`

2. Exclude private pages (dashboards, account, admin, checkout) so they never get a markdown version and the
   MCP server never reads them: \`exclude: ["/dashboard/**", "/account/**"]\`. \`*\` is one path segment,
   \`**\` any depth. \`/api/**\` and \`/_next/**\` are always excluded.

3. If the project has \`app/robots.ts\` or \`public/robots.txt\`, agent-ready leaves robots.txt alone. For the
   best score, delete it and move any extra rules into \`robots: { disallow: ["/private"] }\`.
   Same for an existing \`app/llms.txt\` route or \`public/llms.txt\`: delete it to let agent-ready generate it.

4. Ask the user before choosing \`contentSignals.aiTrain\` (whether AI may train on their content). The default
   states only \`search=yes, ai-input=yes\`.

5. Verify (dev server running):

   \`\`\`bash
   npx agent-ready check http://localhost:3000
   curl -H "Accept: text/markdown" http://localhost:3000/
   \`\`\`

   Open http://localhost:3000/agent-ready/.preview to compare each page with its markdown.

6. Fix what \`check\` reports. Run it from the project folder: every lost point lists What, Why, Where (the
   file in this project) and How (a snippet), biggest gain first. \`--report\` writes the same audit to
   \`.agent-ready/report.md\` (plus \`scores.json\` and \`badge.svg\`) and compares with the previous run, so
   you can show the user the before and after. Items marked "auto-fix" are handled by \`npx agent-ready init\`;
   JSON-LD, server rendering and real 404s are changes to the user's own pages.

## Express / Node.js

\`\`\`bash
npm install agent-ready
\`\`\`

\`\`\`ts
import { agentReady } from "agent-ready/node";
app.use(agentReady({ siteUrl: "https://THEIR-DOMAIN", exclude: ["/admin/**"] }));
\`\`\`

Register it before the routes that render HTML pages and before static file middleware.
For plain \`http\`: \`const mw = agentReady({...}); createServer((req, res) => mw(req, res, () => handler(req, res)))\`.

## Options (all optional except siteUrl)

| Option | Default | Notes |
| --- | --- | --- |
| \`siteUrl\` | required | Public origin, used for canonical links and generated files. |
| \`siteName\` | host | Title of llms.txt and the generated skill. |
| \`exclude\` | \`[]\` | Globs that never get markdown. |
| \`markdown\` | \`{ negotiation: true, suffix: true }\` | \`dir: "agent"\` serves hand-written \`agent/<path>.md\` files instead. |
| \`contentSignals\` | \`{ search: true, aiInput: true }\` | \`false\` to send none. |
| \`robots\` | on unless the project has its own | \`{ aiBots: "allow" \\| "disallow" \\| { GPTBot: "disallow" }, disallow: [] }\` |
| \`llmsTxt\` | on unless the project has its own | \`{ title, description, routes, fullLimit }\` or \`false\`. |
| \`mcp\` | \`/mcp\` unless the project has an /mcp route | Read-only tools: list_pages, search_pages, read_page. \`false\` to turn off. |
| \`apiCatalog\` | \`true\` | RFC 9727 catalog + OpenAPI of the markdown endpoints. |
| \`discovery\` | \`true\` | Agent Skills index and ARD catalog. |
| \`preview\` | dev only | \`/agent-ready/.preview\`. |
| \`cacheTtl\` | \`60\` | Seconds converted markdown stays in memory. |

## Hand-written markdown (dual pages)

For pages where the converted markdown is not good enough (pricing, docs landing pages):

\`\`\`bash
npx agent-ready pages http://localhost:3000 --only /pricing   # writes agent/pricing.md
\`\`\`

Set \`markdown: { dir: "agent" }\`, edit the file, keep the facts identical to the HTML page, and add
\`npx agent-ready pages <url> --check\` to CI: it fails when the HTML page changes after the export.

## Rules

- Never serve agents different facts than people get. Markdown is converted from the same HTML.
- Don't use \`serveMarkdownToBots\` unless the user asks: user-agent switching can look like cloaking.
- Pages that render their text only in the browser produce empty markdown. Render on the server, or hand-write
  the markdown with \`markdown.dir\`.
- Don't add OAuth, A2A or Web Bot Auth files to raise a score unless the site really runs those services.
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
