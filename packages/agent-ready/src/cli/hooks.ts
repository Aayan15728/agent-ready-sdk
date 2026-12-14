/**
 * The git post-commit hook that runs `agent-ready audit --hook` after every commit.
 * It is a marked block, so it lives next to whatever else is in the hook and comes out cleanly.
 * Works with plain .git/hooks, core.hooksPath and Husky (.husky/post-commit).
 */
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";

const realpath = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};
import { isAbsolute, join, relative, sep } from "node:path";

const START = "# >>> agent-ready audit >>>";
const END = "# <<< agent-ready audit <<<";

/** The hook block; `dir` is the project folder relative to the repo root (monorepos), "" for the root. */
export function hookBlock(dir = ""): string {
  const cd = dir ? ` --cwd "${dir.split(sep).join("/")}"` : "";
  return `${START}
# Code audit after each commit (prints the score and next fixes, never blocks the commit).
# Remove with: npx @aayan91/agent-ready hooks uninstall
npx --no-install @aayan91/agent-ready audit --hook${cd} 2>/dev/null || true
${END}`;
}

export const HOOK_BLOCK = hookBlock();

export type HookResult =
  | { status: "installed" | "updated" | "unchanged" | "removed" | "absent"; file: string }
  | { status: "no-git"; file: null };

function git(cwd: string, args: string[]): string | null {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : null;
}

/** The post-commit file git will run for the repo containing `cwd`, or null outside a git repo. */
export function hookFile(cwd: string): string | null {
  const top = git(cwd, ["rev-parse", "--show-toplevel"]);
  if (!top) return null;
  const configured = git(cwd, ["config", "--get", "core.hooksPath"]);
  // Husky v9 sets core.hooksPath to .husky/_ and runs .husky/<hook> from there.
  if (configured && /(^|\/)\.husky\/_\/?$/.test(configured)) return join(top, ".husky", "post-commit");
  if (configured) return join(isAbsolute(configured) ? configured : join(top, configured), "post-commit");
  const dir = git(cwd, ["rev-parse", "--path-format=absolute", "--git-path", "hooks"]) ?? join(top, ".git", "hooks");
  return join(isAbsolute(dir) ? dir : join(cwd, dir), "post-commit");
}

function stripBlock(text: string): string {
  const re = new RegExp(`\\n?${START.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[\\s\\S]*?${END.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\n?`, "g");
  return text.replace(re, "\n");
}

export function installHook(cwd: string): HookResult {
  const file = hookFile(cwd);
  if (!file) return { status: "no-git", file: null };
  const existing = existsSync(file) ? readFileSync(file, "utf8") : null;
  const top = git(cwd, ["rev-parse", "--show-toplevel"]);
  const dir = top ? relative(realpath(top), realpath(cwd)) : "";
  const block = hookBlock(dir.startsWith("..") ? "" : dir);
  const rest = existing === null ? "" : stripBlock(existing).replace(/\n+$/, "");
  const next = /^(#![^\n]*)?\s*$/.test(rest) ? `${rest.trim() || "#!/bin/sh"}\n${block}\n` : `${rest}\n\n${block}\n`;
  const status: "installed" | "updated" | "unchanged" =
    existing === null || !existing.includes(START) ? "installed" : next === existing ? "unchanged" : "updated";
  if (status !== "unchanged") {
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, next);
  }
  chmodSync(file, 0o755);
  return { status, file };
}

export function uninstallHook(cwd: string): HookResult {
  const file = hookFile(cwd);
  if (!file) return { status: "no-git", file: null };
  if (!existsSync(file)) return { status: "absent", file };
  const existing = readFileSync(file, "utf8");
  if (!existing.includes(START)) return { status: "absent", file };
  const rest = stripBlock(existing).replace(/\n{3,}/g, "\n\n").replace(/\n+$/, "\n");
  if (/^(#![^\n]*\n)?\s*$/.test(rest)) unlinkSync(file);
  else writeFileSync(file, rest);
  return { status: "removed", file };
}

export function hookInstalled(cwd: string): boolean {
  const file = hookFile(cwd);
  return Boolean(file && existsSync(file) && readFileSync(file, "utf8").includes(START));
}

export function shortPath(cwd: string, file: string): string {
  const r = relative(cwd, file);
  return r && !r.startsWith("..") ? r : file;
}
