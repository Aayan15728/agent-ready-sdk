import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { unifiedDiff } from "./diff.js";
import { createColors, type CliIo } from "./io.js";
import { writeSkill } from "./skill.js";
import { installHook, shortPath } from "./hooks.js";
import {
  NEXT_CONFIG_FILES,
  manualWrapInstructions,
  newNextConfig,
  wrapNextConfig,
} from "./next-config.js";

export interface InitOptions {
  cwd: string;
  yes?: boolean;
  siteUrl?: string;
  /** Install the agent-ready package when it is missing (the CLI turns this on; --no-install turns it off). */
  install?: boolean;
  /** Also write the coding-agent skill to .claude/skills/agent-ready/SKILL.md. */
  skill?: boolean;
  /** false: don't generate robots.txt (--no-robots). */
  robots?: boolean;
  /** false: don't generate sitemap.xml / sitemap.md (--no-sitemap). */
  sitemap?: boolean;
  /** false: don't add the post-commit audit hook (--no-hooks). */
  hooks?: boolean;
}

export interface PlannedChange {
  /** Absolute path. */
  path: string;
  /** Path relative to the project root, with forward slashes. */
  rel: string;
  kind: "create" | "modify" | "overwrite";
  before: string | null;
  after: string;
}

export interface InitPlan {
  root: string;
  appDir: string;
  changes: PlannedChange[];
  /** Things that are already in place. */
  done: string[];
  warnings: string[];
  /** Manual steps the user has to do (shown after applying). */
  manual: string[];
  hasAgentReadyDependency: boolean;
  packageManager: "pnpm" | "yarn" | "bun" | "npm";
}

export class InitError extends Error {}

const ROUTE_EXTS = ["ts", "tsx", "js", "jsx", "mjs"];

interface PackageJson {
  name?: string;
  homepage?: string;
  description?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
}

function toRel(root: string, p: string): string {
  return relative(root, p).split(sep).join("/");
}

function readText(p: string): string | null {
  try {
    return readFileSync(p, "utf8");
  } catch {
    return null;
  }
}

/** "@scope/my-app" → "my-app". */
export function siteTitleFromPackageName(name: string | undefined): string {
  if (!name) return "My site";
  const base = name.replace(/^@[^/]+\//, "");
  return base || "My site";
}

export function normalizeSiteUrl(raw: string): string {
  let url: URL;
  try {
    // "example.com" → "https://example.com": agents and people often leave the scheme out.
    const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw.trim()) ? raw.trim() : `https://${raw.trim()}`;
    url = new URL(withScheme);
    if (!url.hostname.includes(".") && url.hostname !== "localhost") throw new Error("no domain");
  } catch {
    throw new InitError(`--site-url must be an absolute URL (got "${raw}")`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new InitError(`--site-url must be http(s) (got "${raw}")`);
  }
  return url.toString().replace(/\/+$/, "");
}

function detectPackageManager(root: string): InitPlan["packageManager"] {
  let dir = root;
  for (let i = 0; i < 6; i++) {
    if (existsSync(join(dir, "pnpm-lock.yaml"))) return "pnpm";
    if (existsSync(join(dir, "yarn.lock"))) return "yarn";
    if (existsSync(join(dir, "bun.lockb")) || existsSync(join(dir, "bun.lock"))) return "bun";
    if (existsSync(join(dir, "package-lock.json"))) return "npm";
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return "npm";
}

export function markdownRouteSource(): string {
  return [
    "// agent-ready: markdown pages, llms.txt, robots.txt, discovery files and the MCP server.",
    "// withAgent() in next.config sends those requests here. Nothing else to edit.",
    `export { GET, POST, OPTIONS } from "@aayan91/agent-ready/next/route";`,
    "",
  ].join("\n");
}

export function llmsRouteSource(fn: "llmsTxt" | "llmsFullTxt", title: string, description?: string): string {
  const args = description
    ? `{\n  title: ${JSON.stringify(title)},\n  description: ${JSON.stringify(description)},\n}`
    : `{ title: ${JSON.stringify(title)} }`;
  return [`import { ${fn} } from "@aayan91/agent-ready/next";`, "", `export const GET = ${fn}(${args});`, ""].join("\n");
}

/** Work out every change `init` would make, without touching the disk. */
export function planInit(opts: InitOptions): InitPlan {
  const root = resolve(opts.cwd);
  const pkgPath = join(root, "package.json");
  const pkgRaw = readText(pkgPath);
  if (pkgRaw === null) {
    throw new InitError(`No package.json found in ${root}. Run this in your Next.js app (or pass --cwd).`);
  }
  let pkg: PackageJson;
  try {
    pkg = JSON.parse(pkgRaw) as PackageJson;
  } catch {
    throw new InitError(`Could not parse ${pkgPath}.`);
  }
  const deps = { ...pkg.peerDependencies, ...pkg.devDependencies, ...pkg.dependencies };
  if (!deps.next) {
    throw new InitError(`${pkgPath} does not list "next" as a dependency. agent-ready init supports Next.js apps.`);
  }

  const appCandidates = [join(root, "app"), join(root, "src", "app")];
  const appDir = appCandidates.find((d) => existsSync(d));
  if (!appDir) {
    const pagesOnly = existsSync(join(root, "pages")) || existsSync(join(root, "src", "pages"));
    throw new InitError(
      pagesOnly
        ? "Found a Pages Router app (pages/) but no app/ directory. agent-ready needs the App Router (app/ or src/app/)."
        : "No app/ or src/app/ directory found. agent-ready needs a Next.js App Router app.",
    );
  }

  // --site-url, else package.json "homepage" when it is a real URL. Otherwise the config reads
  // NEXT_PUBLIC_SITE_URL at build time.
  const homepage = typeof pkg.homepage === "string" && /^https?:\/\//.test(pkg.homepage) ? pkg.homepage : undefined;
  const siteUrl = opts.siteUrl ? normalizeSiteUrl(opts.siteUrl) : homepage ? normalizeSiteUrl(homepage) : undefined;
  const gen = { robots: opts.robots, sitemap: opts.sitemap };
  const isTs = existsSync(join(root, "tsconfig.json"));
  const ext = isTs ? "ts" : "js";

  const plan: InitPlan = {
    root,
    appDir,
    changes: [],
    done: [],
    warnings: [],
    manual: [],
    hasAgentReadyDependency: Boolean(deps["@aayan91/agent-ready"] ?? deps["agent-ready"]),
    packageManager: detectPackageManager(root),
  };

  const routeDir = join(appDir, "agent-ready", "[[...path]]");
  const content = markdownRouteSource();
  const existing = ROUTE_EXTS.map((e) => join(routeDir, `route.${e}`)).find((p) => existsSync(p));
  if (!existing) {
    const path = join(routeDir, `route.${ext}`);
    plan.changes.push({ path, rel: toRel(root, path), kind: "create", before: null, after: content });
  } else {
    const before = readText(existing) ?? "";
    const rel = toRel(root, existing);
    if (before === content || (before.includes("agent-ready") && /\bPOST\b/.test(before))) {
      plan.done.push(`${rel} (agent-ready route)`);
    } else if (before.includes("agent-ready")) {
      // An older route that only exported GET: the MCP endpoint needs POST too.
      plan.changes.push({ path: existing, rel, kind: "modify", before, after: content });
    } else {
      plan.changes.push({ path: existing, rel, kind: "overwrite", before, after: content });
    }
  }

  // Files the SDK now generates itself: tell the user what happens to their own versions.
  const own = (paths: string[]) => paths.find((p) => existsSync(join(root, p)));
  const appRel = toRel(root, appDir);
  const ownRobots = own(["public/robots.txt", ...ROUTE_EXTS.map((e) => `${appRel}/robots.${e}`)]);
  if (ownRobots) {
    plan.warnings.push(
      `${ownRobots} exists, so agent-ready leaves robots.txt to it. Delete it to get explicit AI crawler rules and a Content-Signal line (better agent-readiness scores).`,
    );
  }
  const ownLlms = own(["public/llms.txt", ...ROUTE_EXTS.map((e) => `${appRel}/llms.txt/route.${e}`)]);
  if (ownLlms) {
    const generated = mentionsAgentReady(readText(join(root, ownLlms)));
    plan.warnings.push(
      generated
        ? `${ownLlms} is an older agent-ready route; you can delete it (and ${appRel}/llms-full.txt): agent-ready now generates both.`
        : `${ownLlms} exists, so agent-ready links to it instead of generating llms.txt.`,
    );
  }

  // next.config
  const configs = NEXT_CONFIG_FILES.map((f) => join(root, f)).filter((p) => existsSync(p));
  if (configs.length > 1) {
    plan.warnings.push(
      `Multiple Next.js config files found (${configs.map((p) => toRel(root, p)).join(", ")}); using ${toRel(root, configs[0]!)}.`,
    );
  }
  const configPath = configs[0];
  if (!configPath) {
    const kind = isTs ? "ts" : "mjs";
    const path = join(root, `next.config.${kind}`);
    plan.changes.push({ path, rel: toRel(root, path), kind: "create", before: null, after: newNextConfig(kind, siteUrl, gen) });
  } else {
    const rel = toRel(root, configPath);
    const before = readText(configPath) ?? "";
    const result = wrapNextConfig(before, { siteUrl, fileName: configPath, ...gen });
    if (result.status === "already") plan.done.push(`${rel} (already wrapped with withAgent)`);
    else if (result.status === "unsupported") {
      plan.warnings.push(`Could not update ${rel} automatically: ${result.reason}.`);
      plan.manual.push(manualWrapInstructions(rel, siteUrl, gen));
    } else {
      plan.changes.push({ path: configPath, rel, kind: "modify", before, after: result.code });
    }
  }

  if (!siteUrl) {
    plan.manual.push(
      "Set NEXT_PUBLIC_SITE_URL to your public URL (e.g. in .env.production: NEXT_PUBLIC_SITE_URL=https://example.com), or re-run with --site-url.",
    );
  }
  return plan;
}

function mentionsAgentReady(text: string | null): boolean {
  return text !== null && text.includes("agent-ready");
}

function installCommand(pm: InitPlan["packageManager"]): string {
  return pm === "npm" ? "npm install @aayan91/agent-ready" : `${pm} add @aayan91/agent-ready`;
}

/** Write planned changes. Refuses to clobber a file that changed since planning. */
export async function applyPlan(plan: InitPlan, changes = plan.changes): Promise<void> {
  for (const change of changes) {
    let current: string | null = null;
    try {
      current = await readFile(change.path, "utf8");
    } catch {
      current = null;
    }
    if (current !== change.before) {
      throw new InitError(`${change.rel} changed while init was running; nothing more was written. Re-run init.`);
    }
    await mkdir(dirname(change.path), { recursive: true });
    await writeFile(change.path, change.after, "utf8");
  }
}

/** The `init` command. Returns the process exit code. */
export async function runInit(opts: InitOptions, io: CliIo): Promise<number> {
  const c = createColors(io.color);
  let plan: InitPlan;
  try {
    plan = planInit(opts);
  } catch (err) {
    if (err instanceof InitError) {
      io.err(`${c.red("error")} ${err.message}\n`);
      return 1;
    }
    throw err;
  }

  for (const w of plan.warnings) io.out(`${c.yellow("warning")} ${w}\n`);

  // With --yes, never overwrite a pre-existing file that is not ours; it must be reviewed interactively.
  let changes = plan.changes;
  if (opts.yes) {
    const conflicts = changes.filter((ch) => ch.kind === "overwrite");
    for (const ch of conflicts) {
      io.out(
        `${c.yellow("skipped")} ${ch.rel} already exists with different content. Re-run without --yes to review and replace it.\n`,
      );
    }
    changes = changes.filter((ch) => ch.kind !== "overwrite");
  }

  if (changes.length === 0) {
    if (plan.changes.length === 0 && plan.warnings.length === 0) {
      io.out(`${c.green("✓")} agent-ready is already set up in ${plan.root}\n`);
      await finish(plan, opts, io);
      if (!plan.hasAgentReadyDependency) {
        io.out(`\nDon't forget to install the package: ${installCommand(plan.packageManager)}\n`);
      }
      return 0;
    } else if (plan.changes.length === 0) {
      io.out(`agent-ready is already set up where possible in ${plan.root}; see warnings above.\n`);
    } else {
      io.out("Nothing written.\n");
    }
    await finish(plan, opts, io);
    printManual(plan, io);
    return 0;
  }

  io.out(c.bold(`agent-ready init will make these changes in ${plan.root}:\n\n`));
  for (const ch of changes) {
    const tag = ch.kind === "create" ? "create" : ch.kind === "modify" ? "modify" : "overwrite (existing file differs)";
    io.out(`${c.bold(ch.rel)} ${c.dim(`(${tag})`)}\n`);
    io.out(unifiedDiff(ch.rel, ch.before, ch.after, { colors: c }));
    io.out("\n");
  }

  if (!opts.yes) {
    if (io.interactive === false) {
      io.out(`Nothing written: no terminal to ask in. Re-run with ${c.cyan("--yes")} to apply these changes.\n`);
      return 1;
    }
    const answer = (await io.prompt("Apply? (y/N) ")).trim().toLowerCase();
    if (answer !== "y" && answer !== "yes") {
      io.out("Aborted. No files were changed.\n");
      return 1;
    }
  }

  try {
    await applyPlan(plan, changes);
  } catch (err) {
    if (err instanceof InitError) {
      io.err(`${c.red("error")} ${err.message}\n`);
      return 1;
    }
    throw err;
  }
  for (const ch of changes) io.out(`${c.green("✓")} ${ch.kind === "create" ? "created" : "updated"} ${ch.rel}\n`);
  await finish(plan, opts, io);
  printManual(plan, io);
  io.out(`\nThen start your app and run: ${c.cyan("npx @aayan91/agent-ready check http://localhost:3000")}\n`);
  return 0;
}

/** Installs the package (when asked and missing) and writes the coding-agent skill (--skill). */
async function finish(plan: InitPlan, opts: InitOptions, io: CliIo): Promise<void> {
  const c = createColors(io.color);
  if (opts.install && !plan.hasAgentReadyDependency) {
    const cmd = installCommand(plan.packageManager);
    io.out(`\n${c.dim(`$ ${cmd}`)}\n`);
    const [bin, ...args] = cmd.split(" ");
    const r = spawnSync(bin!, args, { cwd: plan.root, stdio: "inherit", shell: process.platform === "win32" });
    if (r.status === 0) {
      plan.hasAgentReadyDependency = true;
      io.out(`${c.green("✓")} installed agent-ready\n`);
    } else {
      io.out(`${c.yellow("warning")} "${cmd}" failed; run it yourself.\n`);
    }
  }
  if (opts.hooks !== false) {
    const r = installHook(plan.root);
    if (r.status === "installed" || r.status === "updated") {
      io.out(`${c.green("✓")} added the git post-commit hook: every commit prints the agent-readiness score and the next fixes ${c.dim(`(${shortPath(plan.root, r.file)}; remove with npx @aayan91/agent-ready hooks uninstall)`)}\n`);
    }
  }
  if (opts.skill) {
    const file = await writeSkill(plan.root);
    io.out(`${c.green("✓")} wrote ${toRel(plan.root, file)} (setup guide for coding agents)\n`);
  }
}

function printManual(plan: InitPlan, io: CliIo): void {
  const c = createColors(io.color);
  const steps = [...plan.manual];
  if (!plan.hasAgentReadyDependency) steps.unshift(`Install the package: ${installCommand(plan.packageManager)}`);
  if (steps.length === 0) return;
  io.out(`\n${c.bold("Next steps:")}\n`);
  steps.forEach((s, i) => io.out(`  ${i + 1}. ${s.replace(/\n/g, "\n     ")}\n`));
}
