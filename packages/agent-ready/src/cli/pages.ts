/**
 * `agent-ready pages <url>`: makes the hand-written half of your dual pages.
 *
 *   agent-ready pages http://localhost:3000             export every page to agent/<path>.md
 *   agent-ready pages http://localhost:3000 --only /pricing,/about
 *   agent-ready pages http://localhost:3000 --check     report hand-written pages whose HTML changed
 *
 * Export fetches the converted markdown from a running site (dev or production), adds a
 * `source_sha256` line to its frontmatter and writes it where `markdown.dir` reads it. Edit the files;
 * the site then serves your version. `--check` refetches the converted markdown and compares hashes, so
 * you know when a page changed after you edited its markdown (exit code 1 in CI).
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { parseSitemap } from "../core/index.js";
import { createColors, type CliIo } from "./io.js";

export interface PagesOptions {
  url: string;
  cwd: string;
  dir: string;
  only?: string[];
  force?: boolean;
  check?: boolean;
  timeout?: number;
}

/** Request header that asks the site for the converted markdown even when a hand-written file exists. */
export const SOURCE_HEADER = "x-agent-ready-source";

export function hashMarkdown(md: string): string {
  return createHash("sha256").update(md, "utf8").digest("hex");
}

/** Adds (or replaces) `source_sha256` in the YAML frontmatter, creating frontmatter when missing. */
export function withSourceHash(md: string, hash: string): string {
  const line = `source_sha256: "${hash}"`;
  const m = /^---\n([\s\S]*?)\n---\n?/.exec(md);
  if (!m) return `---\n${line}\n---\n\n${md}`;
  const fm = m[1]!.split("\n").filter((l) => !/^source_sha256:/.test(l));
  return `---\n${[...fm, line].join("\n")}\n---\n${md.slice(m[0].length)}`;
}

export function readSourceHash(md: string): string | null {
  const m = /^---\n[\s\S]*?^source_sha256:\s*"?([0-9a-f]{64})"?\s*$[\s\S]*?\n---/m.exec(md);
  return m ? m[1]! : null;
}

export function fileForPath(root: string, path: string): string | null {
  let rel: string;
  try {
    rel = path === "/" ? "index" : decodeURIComponent(path.replace(/^\/+|\/+$/g, ""));
  } catch {
    return null; // malformed percent-encoding, e.g. "/100%"
  }
  // resolve() the root too: on Windows "/r" becomes "C:\\r", and the check must compare like with like.
  const base = resolve(root);
  const file = resolve(base, `${rel}.md`);
  return file.startsWith(base + sep) ? file : null;
}

export function pathForFile(root: string, file: string): string {
  const rel = relative(root, file).split(sep).join("/").replace(/\.md$/, "");
  return rel === "index" ? "/" : `/${rel}`;
}

async function fetchText(url: string, headers: Record<string, string>, timeout: number) {
  const res = await fetch(url, { headers: { "user-agent": "agent-ready-cli", ...headers }, signal: AbortSignal.timeout(timeout) });
  return { status: res.status, type: res.headers.get("content-type") ?? "", body: await res.text() };
}

async function convertedMarkdown(origin: string, path: string, timeout: number): Promise<string | null> {
  const res = await fetchText(`${origin}${path}`, { accept: "text/markdown", [SOURCE_HEADER]: "converted" }, timeout);
  if (res.status !== 200 || !res.type.includes("markdown")) return null;
  return res.body;
}

async function sitePaths(origin: string, timeout: number): Promise<string[]> {
  try {
    const res = await fetchText(`${origin}/sitemap.xml`, { accept: "application/xml" }, timeout);
    if (res.status !== 200) return ["/"];
    const paths = parseSitemap(res.body)
      .map((u) => {
        try {
          const url = new URL(u);
          return url.pathname.replace(/\/+$/, "") || "/";
        } catch {
          return null;
        }
      })
      .filter((p): p is string => p !== null);
    return [...new Set(paths)].length ? [...new Set(paths)] : ["/"];
  } catch {
    return ["/"];
  }
}

async function listMarkdownFiles(root: string): Promise<string[]> {
  const out: string[] = [];
  async function walk(d: string) {
    let entries;
    try {
      entries = await readdir(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = join(d, e.name);
      if (e.isDirectory()) await walk(p);
      else if (e.name.endsWith(".md")) out.push(p);
    }
  }
  await walk(root);
  return out.sort();
}

export async function runPages(opts: PagesOptions, io: CliIo): Promise<number> {
  const c = createColors(io.color);
  const origin = new URL(opts.url).origin;
  const root = resolve(opts.cwd, opts.dir);
  const timeout = opts.timeout ?? 10_000;

  if (opts.check) {
    const files = await listMarkdownFiles(root);
    if (files.length === 0) {
      io.out(`No hand-written pages in ${opts.dir}/ yet. Create them with: agent-ready pages ${opts.url}\n`);
      return 0;
    }
    let stale = 0;
    io.out(`${c.bold("Hand-written pages")} in ${opts.dir}/ against ${origin}\n\n`);
    for (const file of files) {
      const path = pathForFile(root, file);
      const saved = readSourceHash(await readFile(file, "utf8"));
      const current = await convertedMarkdown(origin, path, timeout).catch(() => null);
      const name = relative(opts.cwd, file);
      if (current === null) {
        stale++;
        io.out(`  ${c.red("✗")} ${path}  ${c.dim(name)}  page not found on the site\n`);
      } else if (saved === null) {
        io.out(`  ${c.yellow("–")} ${path}  ${c.dim(name)}  no source_sha256, can't tell if the page changed\n`);
      } else if (saved !== hashMarkdown(current)) {
        stale++;
        io.out(`  ${c.yellow("!")} ${path}  ${c.dim(name)}  the HTML page changed since you exported it: review your markdown\n`);
      } else {
        io.out(`  ${c.green("✓")} ${path}  ${c.dim(name)}  up to date\n`);
      }
    }
    io.out(stale ? `\n${stale} page(s) need review.\n` : `\nAll hand-written pages match their HTML pages.\n`);
    return stale ? 1 : 0;
  }

  const paths = opts.only?.length ? opts.only.map((p) => (p.startsWith("/") ? p : `/${p}`).replace(/\/+$/, "") || "/") : await sitePaths(origin, timeout);
  io.out(`${c.bold("Exporting markdown")} for ${paths.length} page(s) from ${origin} to ${opts.dir}/\n\n`);
  let written = 0;
  let failed = 0;
  for (const path of paths) {
    const file = fileForPath(root, path);
    if (!file) {
      failed++;
      io.out(`  ${c.red("✗")} ${path}  unsafe path, skipped\n`);
      continue;
    }
    const name = relative(opts.cwd, file);
    const exists = await readFile(file, "utf8").then(
      () => true,
      () => false,
    );
    if (exists && !opts.force) {
      io.out(`  ${c.dim("–")} ${path}  ${c.dim(name)}  exists, kept (use --force to overwrite)\n`);
      continue;
    }
    const md = await convertedMarkdown(origin, path, timeout).catch(() => null);
    if (md === null) {
      failed++;
      io.out(`  ${c.red("✗")} ${path}  no markdown (is agent-ready set up and the page public?)\n`);
      continue;
    }
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, withSourceHash(md, hashMarkdown(md)));
    written++;
    io.out(`  ${c.green("✓")} ${path}  ${c.dim(name)}\n`);
  }
  io.out(`\n${written} written${failed ? `, ${failed} failed` : ""}.\n`);
  if (written) {
    io.out(`\nNext:\n  1. Edit the files. Keep the facts the same as the HTML page.\n  2. Set markdown: { dir: "${opts.dir}" } in withAgent() (next.config).\n  3. Run "agent-ready pages ${opts.url} --check" to catch pages that changed later.\n`);
  }
  return failed && !written ? 1 : 0;
}
