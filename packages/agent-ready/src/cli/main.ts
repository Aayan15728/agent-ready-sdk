import { parseArgs } from "node:util";
import { resolve } from "node:path";
import { runCheckCommand, normalizeTargetUrl } from "./check.js";
import { runInit } from "./init.js";
import { createColors, createProcessIo, type CliIo } from "./io.js";
import type { PlaywrightLoader } from "./playwright.js";
import { readVersion } from "./version.js";

export const HELP = `agent-ready: make your site readable by AI agents

Usage:
  agent-ready init [--yes] [--cwd <dir>] [--site-url <url>]
  agent-ready check <url> [--json] [--min <score>] [--timeout <ms>]
  agent-ready --help | --version

Commands:
  init     Set up agent-ready in a Next.js App Router project: adds the markdown
           route, /llms.txt and /llms-full.txt routes, and wraps next.config with
           withAgent(). Shows a diff and asks before writing. Safe to re-run.
  check    Score how readable a URL is for AI agents (0-100): markdown via
           Accept header and .md URL, /llms.txt, robots.txt AI bot rules, JSON-LD,
           markdown alternate link, server-rendered text (needs Playwright).

Options:
  --yes, -y          init: apply without asking
  --cwd <dir>        init: project directory (default: current directory)
  --site-url <url>   init: public site URL (default: NEXT_PUBLIC_SITE_URL env var)
  --json             check: print machine-readable JSON
  --min <score>      check: exit with code 1 if the score is below <score>
  --timeout <ms>     check: per-request timeout (default 10000)
  --help, -h         show this help
  --version, -v      show the version

Exit codes:
  0 success, 1 score below --min / init aborted or failed,
  2 invalid usage or the checked URL could not be fetched
`;

export interface MainDeps {
  io?: CliIo;
  loadPlaywright?: PlaywrightLoader;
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
      { cwd: resolve(io.cwd, values.cwd ?? "."), yes: values.yes, siteUrl: values["site-url"] },
      io,
    );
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
    return runCheckCommand({ url, json: values.json, min, timeout, loadPlaywright: deps.loadPlaywright }, io);
  }

  return usageError(io, `unknown command "${command}"`);
}
