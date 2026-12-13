/** Minimal IO abstraction so commands are testable without touching process streams. */
export interface CliIo {
  /** Write to stdout (no newline added). */
  out(text: string): void;
  /** Write to stderr (no newline added). */
  err(text: string): void;
  /** Ask a yes/no question; resolves to the raw answer. */
  prompt(question: string): Promise<string>;
  /** Working directory used when --cwd is not given. */
  cwd: string;
  env: Record<string, string | undefined>;
  /** Whether ANSI colors may be used on stdout. */
  color: boolean;
  /** Whether a person can answer prompt() (stdin is a terminal). */
  interactive?: boolean;
}

export function shouldUseColor(
  env: Record<string, string | undefined>,
  isTTY: boolean | undefined,
): boolean {
  // https://no-color.org: present and non-empty disables color.
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== "") return false;
  if (env.FORCE_COLOR !== undefined && env.FORCE_COLOR !== "" && env.FORCE_COLOR !== "0") return true;
  if (env.TERM === "dumb") return false;
  return Boolean(isTTY);
}

export interface Colors {
  red(s: string): string;
  green(s: string): string;
  yellow(s: string): string;
  cyan(s: string): string;
  dim(s: string): string;
  bold(s: string): string;
}

export function createColors(enabled: boolean): Colors {
  const wrap = (open: number, close: number) => (s: string) =>
    enabled ? `\u001b[${open}m${s}\u001b[${close}m` : s;
  return {
    red: wrap(31, 39),
    green: wrap(32, 39),
    yellow: wrap(33, 39),
    cyan: wrap(36, 39),
    dim: wrap(2, 22),
    bold: wrap(1, 22),
  };
}

/** Strip ANSI escape sequences (used for width calculations and tests). */
export function stripAnsi(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/\u001b\[[0-9;]*m/g, "");
}

export async function createProcessIo(): Promise<CliIo> {
  // Output piped into `head` and closed early: stop quietly instead of crashing.
  process.stdout.on("error", (err: NodeJS.ErrnoException) => {
    if (err.code === "EPIPE") process.exit(0);
    throw err;
  });
  return {
    out: (t) => void process.stdout.write(t),
    err: (t) => void process.stderr.write(t),
    prompt: async (question) => {
      const { createInterface } = await import("node:readline/promises");
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      try {
        return await rl.question(question);
      } catch {
        return "";
      } finally {
        rl.close();
      }
    },
    cwd: process.cwd(),
    env: process.env,
    color: shouldUseColor(process.env, process.stdout.isTTY),
    interactive: process.stdin.isTTY === true,
  };
}
