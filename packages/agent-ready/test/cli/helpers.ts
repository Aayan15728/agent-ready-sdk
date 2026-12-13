import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { CliIo } from "../../src/cli/io.js";
import { stripAnsi } from "../../src/cli/io.js";

export interface TestIo extends CliIo {
  stdout: string;
  stderr: string;
  prompts: string[];
  text(): string;
}

export function createTestIo(opts: { cwd?: string; answer?: string; color?: boolean } = {}): TestIo {
  const io: TestIo = {
    stdout: "",
    stderr: "",
    prompts: [],
    out(t) {
      io.stdout += t;
    },
    err(t) {
      io.stderr += t;
    },
    async prompt(q) {
      io.prompts.push(q);
      return opts.answer ?? "";
    },
    cwd: opts.cwd ?? process.cwd(),
    env: {},
    color: opts.color ?? false,
    text: () => stripAnsi(io.stdout + io.stderr),
  };
  return io;
}

const created: string[] = [];

/** Create a fixture directory in os.tmpdir() from a map of relative path → content. */
export function fixture(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "agent-ready-cli-"));
  created.push(dir);
  for (const [rel, content] of Object.entries(files)) {
    const p = join(dir, rel);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, content);
  }
  return dir;
}

export function cleanupFixtures(): void {
  for (const d of created.splice(0)) rmSync(d, { recursive: true, force: true });
}

export const NEXT_PKG = JSON.stringify({
  name: "@acme/my-site",
  private: true,
  dependencies: { next: "16.0.0", react: "19.0.0" },
});
