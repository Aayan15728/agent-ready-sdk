/**
 * `agent-ready audit`: the readiness audit of a project's *code*, no server needed, plus the live
 * checks when a dev server is running. The git hook runs it after every commit (`--hook`): one short
 * block with the score, the change since the last commit and the next fixes.
 *
 * Code checks find what a live scan can't see coming: private pages that would get a markdown version,
 * pages that only render in the browser, pages without a description for llms.txt, a localhost siteUrl
 * about to ship, a missing sitemap or 404 page.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { isExcluded, normalizeGlob } from "../next/config.js";
import { looksLikeCode, runChecks, wrap, type CheckReport } from "./check.js";
import { createColors, type CliIo, type Colors } from "./io.js";
import type { PlaywrightLoader } from "./playwright.js";
import { detectProject, SDK_CHECKS, type Project } from "./remediation.js";

export type CodeCheckId =
  | "setup"
  | "site-url"
  | "private-pages"
  | "client-pages"
  | "descriptions"
  | "json-ld"
  | "sitemap"
  | "not-found";

export interface CodeCheck {
  id: CodeCheckId;
  label: string;
  weight: number;
  points: number;
  status: "pass" | "warn" | "fail" | "skip";
  detail: string;
  why?: string;
  where?: string[];
  how?: string;
  effort?: string;
  autoFix?: boolean;
}

export interface CodeAudit {
  root: string;
  stack: Project["stack"];
  score: number;
  checks: CodeCheck[];
}

const LABELS: Record<CodeCheckId, string> = {
  setup: "agent-ready is set up",
  "site-url": "Production siteUrl",
  "private-pages": "Private pages excluded",
  "client-pages": "Pages render on the server",
  descriptions: "Page descriptions",
  "json-ld": "JSON-LD structured data",
  sitemap: "Sitemap",
  "not-found": "404 page",
};

const WEIGHTS: Record<CodeCheckId, number> = {
  setup: 25,
  "site-url": 10,
  "private-pages": 15,
  "client-pages": 15,
  descriptions: 10,
  "json-ld": 10,
  sitemap: 10,
  "not-found": 5,
};

type Remedy = Pick<CodeCheck, "why" | "where" | "how" | "effort" | "autoFix">;

function check(id: CodeCheckId, fraction: number | "skip", detail: string, remedy: Remedy = {}): CodeCheck {
  const weight = WEIGHTS[id];
  if (fraction === "skip") return { id, label: LABELS[id], weight, points: 0, status: "skip", detail };
  const points = Math.round(weight * Math.min(1, Math.max(0, fraction)));
  const status = points >= weight ? "pass" : points > 0 ? "warn" : "fail";
  return { id, label: LABELS[id], weight, points, status, detail, ...(points < weight ? remedy : {}) };
}

const PAGE_RE = /^page\.(tsx|ts|jsx|js|mdx|md)$/;
const SKIP_DIRS = new Set(["node_modules", ".next", ".git", "agent-ready", "api"]);

interface PageFile {
  /** Project-relative file path with forward slashes. */
  file: string;
  /** URL path ("/blog/[slug]"). */
  route: string;
  source: string;
}

/** Every page.* under the app directory, with its URL path (route groups and private folders handled). */
export function findPages(root: string, appDir: string): PageFile[] {
  const out: PageFile[] = [];
  const walk = (dir: string, segments: string[]) => {
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of entries) {
      const full = join(dir, name);
      let isDir = false;
      try {
        isDir = statSync(full).isDirectory();
      } catch {
        continue;
      }
      if (isDir) {
        if (SKIP_DIRS.has(name) || name.startsWith("_") || name.startsWith("@")) continue;
        const seg = /^\(.*\)$/.test(name) ? null : name;
        walk(full, seg ? [...segments, seg] : segments);
      } else if (PAGE_RE.test(name)) {
        let source = "";
        try {
          source = readFileSync(full, "utf8");
        } catch {
          /* unreadable */
        }
        out.push({ file: relative(root, full).split(sep).join("/"), route: `/${segments.join("/")}`, source });
      }
    }
  };
  walk(join(root, appDir), []);
  return out.sort((a, b) => a.route.localeCompare(b.route));
}

const CODE_RE = /\.(tsx|ts|jsx|js|mjs|mdx)$/;

/** The first project-relative code file (under `dirs`) whose text matches `re`. */
function findInCode(root: string, dirs: string[], re: RegExp, budget = { files: 3000 }): string | null {
  const walk = (dir: string): string | null => {
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return null;
    }
    for (const name of entries) {
      if (name === "node_modules" || name.startsWith(".")) continue;
      const full = join(dir, name);
      let st;
      try {
        st = statSync(full);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        const hit = walk(full);
        if (hit) return hit;
      } else if (CODE_RE.test(name) && st.size < 512_000 && budget.files-- > 0) {
        try {
          if (re.test(readFileSync(full, "utf8"))) return relative(root, full).split(sep).join("/");
        } catch {
          /* unreadable */
        }
      }
    }
    return null;
  };
  for (const d of dirs) {
    const hit = walk(join(root, d));
    if (hit) return hit;
  }
  return null;
}

const PRIVATE_SEGMENTS =
  /^(dashboard|admin|account|accounts|settings|billing|checkout|cart|profile|me|login|log-in|signin|sign-in|signup|sign-up|register|logout|auth|internal|console|portal|onboarding|workspace|inbox|orders)$/i;

/** Config source without comments (a "// … sitemap: false" hint must not count as the option). */
export function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/[^\n]*/g, "$1");
}

/** Strings in the `exclude: [...]` array of a config file. */
export function excludeGlobs(configSource: string): string[] {
  const m = /\bexclude\s*:\s*\[([^\]]*)\]/.exec(configSource);
  if (!m) return [];
  return [...m[1]!.matchAll(/["'`]([^"'`]+)["'`]/g)].map((x) => normalizeGlob(x[1]!));
}

function read(root: string, file: string | null): string {
  if (!file) return "";
  try {
    return readFileSync(join(root, file), "utf8");
  } catch {
    return "";
  }
}

const list = (items: string[], max = 4) => (items.length > max ? `${items.slice(0, max).join(", ")} +${items.length - max} more` : items.join(", "));

const isLocal = (u: string) => /localhost|127\.0\.0\.1|0\.0\.0\.0/.test(u);

/** Production value of an env var from the env files a production build reads. */
function envValue(root: string, name: string): { value: string; file: string } | null {
  for (const file of [".env.production.local", ".env.production", ".env"]) {
    const v = new RegExp(`^\\s*(?:export\\s+)?${name}\\s*=\\s*["']?([^"'\\s#]+)`, "m").exec(read(root, file))?.[1];
    if (v) return { value: v, file };
  }
  return null;
}

function siteUrlCheck(root: string, configFile: string, source: string): CodeCheck {
  const why =
    "siteUrl goes into canonical links, llms.txt, robots.txt, sitemaps and the MCP card. A localhost URL in production points agents at nothing.";
  const how = `Set the public URL: siteUrl: "https://your-site.com" in ${configFile}, or the env var in your host's production settings (Vercel: Settings → Environment Variables).`;
  const expr = /\bsiteUrl\s*:\s*([^,\n]+)/.exec(source)?.[1]?.trim();
  const literal = expr ? /^(["'`])([^"'`]+)\1\s*(?:[,})\]]|$)/.exec(expr)?.[2] : undefined;
  if (literal) {
    return isLocal(literal)
      ? check("site-url", 0, `siteUrl is ${literal}`, { why, where: [configFile], how, effort: "1 min" })
      : check("site-url", 1, literal);
  }
  const vars = expr ? [...expr.matchAll(/process\.env\.([A-Z0-9_]+)/g)].map((m) => m[1]!) : ["NEXT_PUBLIC_SITE_URL"];
  for (const name of vars) {
    const found = envValue(root, name);
    if (found && !isLocal(found.value)) return check("site-url", 1, `${name}=${found.value} (${found.file})`);
  }
  if (!expr) {
    try {
      const home = (JSON.parse(read(root, "package.json")) as { homepage?: string }).homepage;
      if (home && !isLocal(home)) return check("site-url", 1, `package.json homepage ${home}`);
    } catch {
      /* no homepage */
    }
  }
  const fallback = expr ? /["'`]([^"'`]+)["'`]/.exec(expr)?.[1] : undefined;
  const names = vars.join(" or ") || "siteUrl";
  return check(
    "site-url",
    fallback && isLocal(fallback) ? 0.5 : 0.7,
    `${names} isn't set in a production env file${fallback ? `; it falls back to ${fallback}` : ""}`,
    { why, where: [configFile, "your host's environment variables"], how: `${how} Already set on your host? Then this is fine.`, effort: "2 min" },
  );
}

/** The code audit of the project at `cwd` (or the nearest folder above it with a package.json). */
export function auditProject(cwd: string): CodeAudit {
  let root = cwd;
  while (!existsSync(join(root, "package.json")) && dirname(root) !== root) root = dirname(root);
  const p = detectProject(root);
  const checks: CodeCheck[] = [];

  if (p.stack === "next") {
    const configFile = p.nextConfig ?? "next.config.ts";
    const config = stripComments(read(root, p.nextConfig));
    const appDir = p.appDir ?? "app";
    const routeFile = ["ts", "js", "tsx", "jsx"].map((e) => `${appDir}/agent-ready/[[...path]]/route.${e}`).find((f) => existsSync(join(root, f)));
    const routeSrc = read(root, routeFile ?? null);
    const routeOk = /agent-ready\/next\/route/.test(routeSrc) && /\bPOST\b/.test(routeSrc);
    const setupHow = "Run `npx @aayan91/agent-ready init`.";
    const setupWhy = "Without withAgent() and the route file, agents get HTML only: no markdown, llms.txt, robots rules or MCP server.";
    if (p.wired && routeOk) checks.push(check("setup", 1, `withAgent() in ${configFile}, ${routeFile}`));
    else if (p.wired) {
      checks.push(
        check("setup", routeFile ? 0.7 : 0.5, routeFile ? `${routeFile} doesn't export POST (the MCP server needs it)` : `no ${appDir}/agent-ready/[[...path]]/route.ts`, {
          why: setupWhy,
          where: [routeFile ?? `${appDir}/agent-ready/[[...path]]/route.ts`],
          how: `${setupHow} It writes: export { GET, POST, OPTIONS } from "@aayan91/agent-ready/next/route";`,
          effort: "1 min",
          autoFix: true,
        }),
      );
    } else {
      checks.push(check("setup", routeFile ? 0.3 : 0, `withAgent() is not in ${configFile}`, { why: setupWhy, where: [configFile], how: setupHow, effort: "2 min", autoFix: true }));
    }

    checks.push(p.wired ? siteUrlCheck(root, configFile, config) : check("site-url", "skip", "not set up yet"));

    const pages = p.appDir ? findPages(root, appDir) : [];
    const exclude = excludeGlobs(config);
    const privateRoutes = [...new Set(pages.map((pg) => pg.route).filter((r) => r.split("/").some((s) => PRIVATE_SEGMENTS.test(s))))];
    const exposed = privateRoutes.filter((r) => !isExcluded(r, exclude));
    if (privateRoutes.length === 0) checks.push(check("private-pages", 1, "no account, admin or checkout pages found"));
    else if (exposed.length === 0) checks.push(check("private-pages", 1, `${privateRoutes.length} private page${privateRoutes.length === 1 ? "" : "s"} excluded`));
    else {
      const globs = [
        ...new Set(
          exposed.map((r) => {
            const segs = r.split("/").filter(Boolean);
            return `/${segs.slice(0, segs.findIndex((s) => PRIVATE_SEGMENTS.test(s)) + 1).join("/")}/**`;
          }),
        ),
      ];
      checks.push(
        check("private-pages", 1 - exposed.length / privateRoutes.length, `not excluded: ${list(exposed)}`, {
          why: "Pages behind sign-in shouldn't get a markdown version, an llms.txt entry or MCP access. agent-ready fetches pages without cookies, so they'd turn into login-page markdown at best.",
          where: [configFile],
          how: `Add them to the agent-ready options:\nexclude: [${[...exclude.map((e) => JSON.stringify(e)), ...globs.map((g) => JSON.stringify(g))].join(", ")}],`,
          effort: "1 min",
        }),
      );
    }

    const content = pages.filter((pg) => !pg.route.split("/").some((s) => PRIVATE_SEGMENTS.test(s)) && !isExcluded(pg.route, exclude));
    const client = content.filter((pg) => /^\s*(?:\/\/[^\n]*\n|\/\*[\s\S]*?\*\/\s*)*["']use client["']/.test(pg.source));
    if (content.length === 0) checks.push(check("client-pages", "skip", "no public pages found"));
    else if (client.length === 0) checks.push(check("client-pages", 1, `${content.length} public page${content.length === 1 ? "" : "s"}, none client-only`));
    else {
      checks.push(
        check("client-pages", 1 - client.length / content.length, `"use client" pages: ${list(client.map((c) => c.route))}`, {
          why: "A page marked \"use client\" renders its text in the browser. Agents don't run JavaScript, so its markdown comes out nearly empty.",
          where: client.slice(0, 4).map((c) => c.file),
          how: "Keep the page a Server Component and move the interactive parts into small \"use client\" components it imports. Or hand-write its markdown: npx @aayan91/agent-ready pages http://localhost:3000 --only " + client[0]!.route,
          effort: "30 min",
        }),
      );
    }

    const layout = read(root, p.layout);
    const rootDescription = /(metadata|generateMetadata)[\s\S]*\bdescription\s*:/.test(layout);
    const described = content.filter((pg) => /(export\s+const\s+metadata|generateMetadata)[\s\S]*\bdescription\s*:/.test(pg.source) || /^description\s*:/m.test(pg.source));
    if (content.length) {
      const frac = (rootDescription ? 0.4 : 0) + 0.6 * (described.length / content.length);
      const missing = content.filter((pg) => !described.includes(pg)).map((pg) => pg.route);
      checks.push(
        check("descriptions", frac, `${described.length}/${content.length} pages have their own description${rootDescription ? "" : "; the root layout has none"}`, {
          why: "llms.txt, sitemap.md and the MCP server describe each page with its meta description. Without one, every page shows the same text, or none.",
          where: [...(rootDescription ? [] : [p.layout ?? `${appDir}/layout.tsx`]), ...content.filter((pg) => !described.includes(pg)).slice(0, 3).map((pg) => pg.file)],
          how: `export const metadata = { title: "Pricing", description: "One sentence on what this page is." };${missing.length ? `\nMissing on: ${list(missing)}` : ""}`,
          effort: "10 min",
        }),
      );
    }

    const ldFile = findInCode(root, [appDir, "components", "src/components", "lib", "src/lib", "src"].filter((d, i, a) => a.indexOf(d) === i), /application\/ld\+json|next-seo|schema-dts/);
    checks.push(
      ldFile
        ? check("json-ld", 1, `found in ${ldFile}`)
        : check("json-ld", 0, "no JSON-LD anywhere in the app", {
            why: "Structured data tells agents and search engines what a page is (organization, article, product) without guessing from layout.",
            where: [p.layout ?? `${appDir}/layout.tsx`],
            how: `<script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify({\n  "@context": "https://schema.org", "@type": "WebSite", name: "Your site", url: "https://your-site.com",\n}) }} />`,
            effort: "10 min",
          }),
    );

    if (p.sitemap) checks.push(check("sitemap", 1, p.sitemap));
    else if (p.wired && !/\bsitemap\s*:\s*false/.test(config)) {
      checks.push(
        check("sitemap", 0.7, "none of your own; agent-ready serves one from a crawl of your links", {
          why: "The crawl only finds pages your links reach. A sitemap lists every page, with dates, for search engines and agents alike.",
          where: [`${appDir}/sitemap.ts`],
          how: `export default function sitemap() {\n  return [{ url: "https://your-site.com/", lastModified: new Date() }];\n}`,
          effort: "10 min",
        }),
      );
    } else {
      checks.push(check("sitemap", 0, "no sitemap", { why: "Agents and llms.txt find pages through the sitemap.", where: [`${appDir}/sitemap.ts`], how: "Add app/sitemap.ts, or run `npx @aayan91/agent-ready init` to have one generated.", effort: "10 min" }));
    }

    const dynamic = content.filter((pg) => /\[[^\]]+\]/.test(pg.route));
    const unguarded = dynamic.filter((pg) => !/\bnotFound\s*\(/.test(pg.source) && !/generateStaticParams/.test(pg.source));
    const frac = (p.notFound ? 0.6 : 0) + 0.4 * (dynamic.length ? 1 - unguarded.length / dynamic.length : 1);
    checks.push(
      check("not-found", frac, `${p.notFound ? p.notFound : "no not-found page"}${unguarded.length ? `; ${unguarded.length === 1 ? "1 dynamic page never calls" : `${unguarded.length} dynamic pages never call`} notFound()` : ""}`, {
        why: "Missing records should answer 404. A page that renders an empty shell with 200 gets indexed by agents as real content.",
        where: [...(p.notFound ? [] : [`${appDir}/not-found.tsx`]), ...unguarded.slice(0, 3).map((pg) => pg.file)],
        how: 'import { notFound } from "next/navigation";\nif (!post) notFound();',
        effort: "10 min",
      }),
    );
  } else if (p.stack === "node") {
    const server = p.server ?? "your server entry";
    const src = stripComments(read(root, p.server));
    checks.push(
      p.wired
        ? check("setup", 1, `agentReady() in ${server}`)
        : check("setup", 0, `agentReady() is not in ${server}`, {
            why: "Without the middleware, agents get HTML only: no markdown, llms.txt, robots rules or MCP server.",
            where: [server],
            how: 'import { agentReady } from "@aayan91/agent-ready/node";\napp.use(agentReady({ siteUrl: "https://your-site.com" }));',
            effort: "2 min",
          }),
    );
    checks.push(p.wired ? siteUrlCheck(root, server, src) : check("site-url", "skip", "not set up yet"));
  }

  let earned = 0;
  let possible = 0;
  for (const c of checks) {
    if (c.status === "skip") continue;
    earned += c.points;
    possible += c.weight;
  }
  return { root, stack: p.stack, score: possible ? Math.round((100 * earned) / possible) : 0, checks };
}

// ---------------------------------------------------------------------------------------------------

interface LastRun {
  code: number;
  live: number | null;
  commit: string | null;
}

function git(root: string, args: string[]): string | null {
  const r = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : null;
}

/** Last scores live inside .git, so the hook never leaves the working tree dirty. */
function statePath(root: string, hook: boolean): string | null {
  const gitDir = git(root, ["rev-parse", "--absolute-git-dir"]);
  return gitDir ? join(gitDir, "agent-ready", hook ? "last-commit.json" : "last-audit.json") : null;
}

function readLast(root: string, hook: boolean): LastRun | null {
  const f = statePath(root, hook);
  if (!f) return null;
  try {
    return JSON.parse(readFileSync(f, "utf8")) as LastRun;
  } catch {
    return null;
  }
}

function writeLast(root: string, hook: boolean, run: LastRun): void {
  const f = statePath(root, hook);
  if (!f) return;
  try {
    mkdirSync(dirname(f), { recursive: true });
    writeFileSync(f, JSON.stringify(run) + "\n");
  } catch {
    /* best effort */
  }
}

async function devServer(url: string | undefined): Promise<string | null> {
  const candidates = url ? [url] : [`http://localhost:${process.env.PORT ?? 3000}`];
  for (const u of candidates) {
    try {
      const r = await fetch(u, { signal: AbortSignal.timeout(url ? 10000 : 800), redirect: "manual" });
      await r.body?.cancel().catch(() => undefined);
      return u;
    } catch {
      /* not running */
    }
  }
  return null;
}

function delta(now: number, before: number | null | undefined, c: Colors): string {
  if (before === null || before === undefined) return "";
  const d = now - before;
  if (d === 0) return c.dim(" (no change)");
  return d > 0 ? c.green(` (+${d})`) : c.red(` (${d})`);
}

interface Fix {
  gain: number;
  label: string;
  detail: string;
  where?: string[];
  how?: string;
  why?: string;
  autoFix?: boolean;
}

function fixesOf(audit: CodeAudit, live: CheckReport | null): Fix[] {
  const fixes: Fix[] = audit.checks
    .filter((ch) => ch.status !== "skip" && ch.points < ch.weight)
    .map((ch) => ({ gain: ch.weight - ch.points, label: ch.label, detail: ch.detail, where: ch.where, how: ch.how, why: ch.why, autoFix: ch.autoFix }));
  // Live checks the code audit can't see (markdown served, headers, MCP answering...).
  const covered = new Set<string>(["json-ld", "sitemap", "not-found"]);
  const setUp = audit.checks.some((ch) => ch.id === "setup" && ch.status === "pass");
  // Not set up yet: the setup fix covers every check the SDK answers.
  if (!setUp) for (const id of SDK_CHECKS) covered.add(id);
  if (live && setUp) {
    // Set up in the code, yet the server doesn't answer like it: it runs older code, or another app.
    const stale = live.checks.filter((ch) => ch.status !== "skip" && ch.points < ch.weight && SDK_CHECKS.includes(ch.id));
    if (stale.length > 1) {
      for (const ch of stale) covered.add(ch.id);
      const host = new URL(live.url).host;
      fixes.push({
        gain: stale.reduce((n, ch) => n + ch.weight - ch.points, 0),
        label: "Dev server isn't running this code (live)",
        detail: `${stale.length} checks agent-ready answers fail on ${host}`,
        why: "agent-ready is set up in the code, but the server answered without it: it was started before the setup, or it's another app.",
        how: `Restart the dev server, then run npx @aayan91/agent-ready audit again. Wrong port? Pass --url http://localhost:<port>.`,
      });
    }
  }
  if (live) {
    for (const ch of live.checks) {
      if (ch.status === "skip" || ch.points >= ch.weight || covered.has(ch.id)) continue;
      fixes.push({ gain: ch.weight - ch.points, label: `${ch.label} (live)`, detail: ch.detail, where: ch.where, how: ch.how ?? ch.fix, why: ch.why, autoFix: ch.autoFix });
    }
  }
  return fixes.sort((a, b) => b.gain - a.gain);
}

export interface AuditCommandOptions {
  cwd: string;
  url?: string;
  /** false: code checks only, don't look for a dev server. */
  live?: boolean;
  hook?: boolean;
  json?: boolean;
  min?: number;
  loadPlaywright?: PlaywrightLoader;
}

/** The `audit` command. Exit 0, or 1 when --min is set and the code score is below it. */
export async function runAudit(opts: AuditCommandOptions, io: CliIo): Promise<number> {
  const c = createColors(io.color);
  const audit = auditProject(opts.cwd);
  const server = opts.live === false ? null : await devServer(opts.url);
  let live: CheckReport | null = null;
  if (server) {
    try {
      live = await runChecks(server, { timeout: 8000, loadPlaywright: opts.loadPlaywright ?? (async () => null), project: detectProject(audit.root) });
    } catch {
      live = null;
    }
  }
  const hook = Boolean(opts.hook);
  const last = readLast(audit.root, hook);
  const commit = git(audit.root, ["rev-parse", "--short", "HEAD"]);
  writeLast(audit.root, hook, { code: audit.score, live: live?.score ?? null, commit });
  const fixes = fixesOf(audit, live);
  const failed = opts.min !== undefined && audit.score < opts.min;

  if (opts.json) {
    io.out(JSON.stringify({ ...audit, live, previous: last, fixes }, null, 2) + "\n");
    return failed ? 1 : 0;
  }

  if (audit.stack === "other" && !live) {
    if (!opts.hook) io.out(`${c.bold("agent-ready audit")}: no Next.js or Node.js server project here. Audit a live site instead: npx @aayan91/agent-ready check <url>\n`);
    return 0;
  }

  if (opts.hook) {
    const parts = [`code ${c.bold(`${audit.score}/100`)}${delta(audit.score, last?.code, c)}`];
    if (live) parts.push(`live ${c.bold(`${live.score}/100`)}${delta(live.score, last?.live, c)} ${c.dim(new URL(server!).host)}`);
    io.out(`\n${c.bold("agent-ready")}  ${parts.join("  ·  ")}\n`);
    for (const f of fixes.slice(0, 3)) {
      const where = f.where?.length ? c.dim(` → ${f.where[0]}`) : "";
      io.out(`  ${c.green(`+${f.gain}`.padStart(3))}  ${f.label}: ${f.detail}${where}\n`);
    }
    if (fixes.length) io.out(c.dim(`  details and fixes: npx @aayan91/agent-ready audit\n`));
    io.out("\n");
    return 0;
  }

  io.out(`${c.bold("agent-ready audit")} ${relative(opts.cwd, audit.root) || "."} ${c.dim(`(${audit.stack === "next" ? "Next.js" : audit.stack === "node" ? "Node.js" : "unknown stack"})`)}\n\n`);
  const width = Math.max(...audit.checks.map((x) => x.label.length));
  for (const ch of audit.checks) {
    const sym = ch.status === "pass" ? c.green("✓") : ch.status === "skip" ? c.dim("–") : ch.status === "warn" ? c.yellow("✗") : c.red("✗");
    const pts = ch.status === "skip" ? `–/${ch.weight}` : `${ch.points}/${ch.weight}`;
    io.out(`  ${sym} ${ch.label.padEnd(width)}  ${pts.padStart(5)}  ${ch.status === "skip" ? c.dim(ch.detail) : ch.detail}\n`);
  }
  io.out(`\n  ${c.bold("Code score")} ${c.bold(`${audit.score}/100`)}${delta(audit.score, last?.code, c)}\n`);
  if (live) io.out(`  ${c.bold("Live score")} ${c.bold(`${live.score}/100`)}${delta(live.score, last?.live, c)} ${c.dim(`(${server})`)}\n`);
  else if (opts.live !== false) io.out(c.dim(`  No dev server on localhost:${process.env.PORT ?? 3000}: start it (or pass --url) to add the live checks.\n`));

  if (fixes.length) {
    io.out(`\n${c.bold("  Fix first (biggest gains first):")}\n`);
    const pad = "              ";
    fixes.forEach((f, i) => {
      io.out(`\n  ${String(i + 1).padStart(2)}. ${c.green(`+${f.gain}`.padStart(3))}  ${c.bold(f.label)}${f.autoFix ? c.dim("  auto-fix: npx @aayan91/agent-ready init") : ""}\n`);
      io.out(`       ${c.dim("What ")}  ${f.detail}\n`);
      if (f.why) io.out(`       ${c.dim("Why  ")}  ${wrap(f.why, 84).join(`\n${pad}`)}\n`);
      if (f.where?.length) io.out(`       ${c.dim("Where")}  ${f.where.join(", ")}\n`);
      if (f.how) io.out(`       ${c.dim("How  ")}  ${f.how.split("\n").flatMap((l) => (looksLikeCode(l) ? [l] : wrap(l, 84))).join(`\n${pad}`)}\n`);
    });
  }
  if (failed) io.out(c.red(`\n  below --min ${opts.min}\n`));
  return failed ? 1 : 0;
}
