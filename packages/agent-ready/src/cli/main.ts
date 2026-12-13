import { parseArgs } from "node:util";
import { resolve } from "node:path";
import { runCheckCommand, normalizeTargetUrl } from "./check.js";
import { runInit } from "./init.js";
import { runPages } from "./pages.js";
import { runSkill } from "./skill.js";
import { createColors, createProcessIo, type CliIo } from "./io.js";
import type { PlaywrightLoader } from "./playwright.js";
import { readVersion } from "./version.js";

export const HELP = `agent-ready: make your site readable by AI agents

Usage:
  agent-ready init [--yes] [--site-url <url>] [--cwd <dir>] [--no-robots] [--no-sitemap] [--skill]
  agent-ready check <url> [--json] [--min <score>] [--report] [--cwd <dir>]
  agent-ready pages <url> [--dir agent] [--only /a,/b] [--force] [--check]
  agent-ready skill [--dir <dir>] [--print]
  agent-ready --help | --version

Commands:
  init     Set up agent-ready in a Next.js App Router project: installs the
           package, wraps next.config with withAgent() and adds one route file.
           Shows a diff and asks first (--yes skips the question, for scripts and
           coding agents). Safe to re-run.
  check    Audit how readable a URL is for AI agents (0-100). Every lost point
           comes with what failed, why it matters, where the fix goes in your
           project (run it from the project folder) and how, biggest gain first.
           Checks markdown, llms.txt, robots.txt, sitemap, Content-Signal, MCP,
           Agent Skills, 404s, JSON-LD and server-rendered text.
  pages    Make the hand-written half of your dual pages: exports each page's
           markdown from a running site into agent/<path>.md for you to edit.
           --check reports hand-written pages whose HTML page changed since.
  skill    Write the agent-ready skill for coding agents to
           .claude/skills/agent-ready/SKILL.md (--print writes it to stdout).

Options:
  --yes, -y          init: apply without asking
  --cwd <dir>        init, check: project directory (default: current directory)
  --site-url <url>   init: public site URL (default: package.json homepage, else
                     the NEXT_PUBLIC_SITE_URL env var at build time)
  --no-install       init: don't install the package
  --no-robots        init: don't generate robots.txt (keep yours, or serve none)
  --no-sitemap       init: don't generate sitemap.xml or sitemap.md
  --skill            init: also write the coding-agent skill
  --json             check: print machine-readable JSON
  --min <score>      check: exit with code 1 if the score is below <score>
  --report           check: write report.md, scores.json and badge.svg to
                     .agent-ready/ and compare with the previous run
  --out <dir>        check: folder for --report (default: .agent-ready)
  --timeout <ms>     check, pages: per-request timeout (default 10000)
  --dir <dir>        pages: folder for hand-written markdown (default: agent)
  --only <paths>     pages: comma-separated page paths (default: every page in sitemap.xml)
  --force            pages: overwrite existing files
  --check            pages: compare hand-written files with the current pages
  --help, -h         show this help
  --version, -v      show the version

Exit codes:
  0 success, 1 score below --min / init aborted or failed,
  2 invalid usage or the checked URL could not be fetched
`;

export interface MainDeps {
  io?: CliIo;
  loadPlaywright?: PlaywrightLoader;
  /** Tests: never run a package manager. */
  noInstall?: boolean;
}

function usageError(io: CliIo, message: string): number {
  const c = createColors(io.color);
  io.err(`${c.red("error")} ${message}\nRun "agent-ready --help" for usage.\n`);
  return 2;
}

/** CLI entry point. Returns the process exit code. */
export async function main(argv: string[], deps: MainDeps = {}): Promise<number> {
  const io = deps.io ?? (await createProcessIo());
  const [command, ...rest] = argv;

  if (command === undefined || command === "--help" || command === "-h" || command === "help") {
    io.out(HELP);
    return command === undefined ? 2 : 0;
  }
  if (command === "--version" || command === "-v" || command === "version") {
    io.out(`${readVersion()}\n`);
    return 0;
  }

  if (command === "init") {
    let values;
    try {
      ({ values } = parseArgs({
        args: rest,
        strict: true,
        allowPositionals: false,
        options: {
          yes: { type: "boolean", short: "y" },
          cwd: { type: "string" },
          "site-url": { type: "string" },
          "no-install": { type: "boolean" },
          "no-robots": { type: "boolean" },
          "no-sitemap": { type: "boolean" },
          skill: { type: "boolean" },
          help: { type: "boolean", short: "h" },
        },
      }));
    } catch (err) {
      return usageError(io, (err as Error).message);
    }
    if (values.help) {
      io.out(HELP);
      return 0;
    }
    return runInit(
      {
        cwd: resolve(io.cwd, values.cwd ?? "."),
        yes: values.yes,
        siteUrl: values["site-url"],
        install: !values["no-install"] && !deps.noInstall,
        skill: values.skill,
        robots: values["no-robots"] ? false : undefined,
        sitemap: values["no-sitemap"] ? false : undefined,
      },
      io,
    );
  }

  if (command === "skill") {
    let values;
    try {
      ({ values } = parseArgs({
        args: rest,
        strict: true,
        allowPositionals: false,
        options: { dir: { type: "string" }, cwd: { type: "string" }, print: { type: "boolean" }, help: { type: "boolean", short: "h" } },
      }));
    } catch (err) {
      return usageError(io, (err as Error).message);
    }
    if (values.help) {
      io.out(HELP);
      return 0;
    }
    return runSkill({ cwd: resolve(io.cwd, values.cwd ?? "."), dir: values.dir, print: values.print }, io);
  }

  if (command === "check") {
    let values;
    let positionals: string[];
    try {
      ({ values, positionals } = parseArgs({
        args: rest,
        strict: true,
        allowPositionals: true,
        options: {
          json: { type: "boolean" },
          min: { type: "string" },
          timeout: { type: "string" },
          cwd: { type: "string" },
          report: { type: "boolean" },
          out: { type: "string" },
          help: { type: "boolean", short: "h" },
        },
      }));
    } catch (err) {
      return usageError(io, (err as Error).message);
    }
    if (values.help) {
      io.out(HELP);
      return 0;
    }
    if (positionals.length !== 1) return usageError(io, "check needs exactly one URL, e.g. agent-ready check https://example.com");
    const url = positionals[0]!;
    try {
      normalizeTargetUrl(url);
    } catch {
      return usageError(io, `invalid URL: ${url}`);
    }
    let min: number | undefined;
    if (values.min !== undefined) {
      min = Number(values.min);
      if (!Number.isFinite(min) || min < 0 || min > 100) return usageError(io, "--min must be a number from 0 to 100");
    }
    let timeout: number | undefined;
    if (values.timeout !== undefined) {
      timeout = Number(values.timeout);
      if (!Number.isInteger(timeout) || timeout <= 0) return usageError(io, "--timeout must be a positive integer (ms)");
    }
    const cwd = resolve(io.cwd, values.cwd ?? ".");
    const reportDir = values.report || values.out ? resolve(cwd, values.out ?? ".agent-ready") : undefined;
    return runCheckCommand({ url, json: values.json, min, timeout, loadPlaywright: deps.loadPlaywright, cwd, reportDir }, io);
  }

  if (command === "pages") {
    let values;
    let positionals: string[];
    try {
      ({ values, positionals } = parseArgs({
        args: rest,
        strict: true,
        allowPositionals: true,
        options: {
          dir: { type: "string" },
          only: { type: "string" },
          force: { type: "boolean" },
          check: { type: "boolean" },
          cwd: { type: "string" },
          timeout: { type: "string" },
          help: { type: "boolean", short: "h" },
        },
      }));
    } catch (err) {
      return usageError(io, (err as Error).message);
    }
    if (values.help) {
      io.out(HELP);
      return 0;
    }
    if (positionals.length !== 1) return usageError(io, "pages needs the site URL, e.g. agent-ready pages http://localhost:3000");
    let url: string;
    try {
      url = normalizeTargetUrl(positionals[0]!).toString();
    } catch {
      return usageError(io, `invalid URL: ${positionals[0]}`);
    }
    const dir = values.dir ?? "agent";
    if (dir.startsWith("/") || dir.split(/[\\/]/).includes("..")) return usageError(io, "--dir must be a folder inside the project");
    const timeout = values.timeout !== undefined ? Number(values.timeout) : undefined;
    if (timeout !== undefined && (!Number.isInteger(timeout) || timeout <= 0)) return usageError(io, "--timeout must be a positive integer (ms)");
    return runPages(
      {
        url,
        cwd: resolve(io.cwd, values.cwd ?? "."),
        dir,
        only: values.only?.split(",").map((s) => s.trim()).filter(Boolean),
        force: values.force,
        check: values.check,
        timeout,
      },
      io,
    );
  }

  return usageError(io, `unknown command "${command}"`);
}
