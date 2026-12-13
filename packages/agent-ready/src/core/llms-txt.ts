import type { BuildLlmsTxtOptions, LlmsPage } from "./types";

const DUMMY_ORIGIN = "http://agent-ready.invalid";
const ROOT_SECTION = "Pages";

interface ParsedPage {
  page: LlmsPage;
  /** Path segments, decoded, without empty parts. */
  segments: string[];
  /** Sort key: pathname + search. */
  sortKey: string;
  href: string;
}

function oneLine(text: string | undefined): string {
  return (text ?? "").replace(/\s+/g, " ").trim();
}

function parsePage(page: LlmsPage): ParsedPage | undefined {
  const raw = page.url?.trim();
  if (!raw) return undefined;
  let url: URL;
  let absolute = true;
  try {
    url = new URL(raw);
  } catch {
    try {
      url = new URL(raw, DUMMY_ORIGIN);
      absolute = false;
    } catch {
      return undefined;
    }
  }
  url.hash = "";
  const segments = url.pathname
    .split("/")
    .filter(Boolean)
    .map((s) => {
      try {
        return decodeURIComponent(s);
      } catch {
        return s;
      }
    });
  const href = absolute ? url.href : url.pathname + url.search;
  return { page, segments, sortKey: url.pathname.replace(/\/+$/, "") + url.search, href };
}

/** `/` -> `/index.md`, `/blog/x` -> `/blog/x.md`, `/docs/` -> `/docs.md`. Query is kept, hash dropped. */
export function toMarkdownUrl(href: string): string {
  const absolute = /^[a-z][a-z\d+.-]*:/i.test(href);
  let url: URL;
  try {
    url = absolute ? new URL(href) : new URL(href, DUMMY_ORIGIN);
  } catch {
    return href;
  }
  url.hash = "";
  let path = url.pathname.replace(/\/+$/, "");
  if (path === "") path = "/index";
  if (!/\.md$/i.test(path)) path += ".md";
  url.pathname = path;
  return absolute ? url.href : url.pathname + url.search;
}

function humanize(segment: string): string {
  const words = segment.replace(/\.[a-z0-9]+$/i, "").split(/[-_\s]+/).filter(Boolean);
  return words.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ") || segment;
}

function escapeLinkText(text: string): string {
  return text.replace(/([\\[\]])/g, "\\$1");
}

function escapeLinkUrl(url: string): string {
  return url.replace(/ /g, "%20").replace(/\(/g, "%28").replace(/\)/g, "%29");
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Build an llms.txt file (https://llmstxt.org): `# Title`, `> description`, then `## Section` groups by first path
 * segment ("## Pages" for top-level pages), with `- [Title](url): description` lines.
 * Output is deterministic: "Pages" first, other sections alphabetically, pages sorted by path, duplicates removed.
 */
export function buildLlmsTxt(opts: BuildLlmsTxtOptions): string {
  const markdownLinks = opts.markdownLinks !== false;

  const seen = new Set<string>();
  const parsed: ParsedPage[] = [];
  for (const page of opts.pages ?? []) {
    const p = parsePage(page);
    if (!p) continue;
    const key = p.href.replace(/\/+(?=$|\?)/, "");
    if (seen.has(key)) continue;
    seen.add(key);
    parsed.push(p);
  }

  // A first segment becomes its own section only when it has nested pages (e.g. /blog/*).
  const nestedSections = new Set(parsed.filter((p) => p.segments.length >= 2).map((p) => p.segments[0]!));

  const sections = new Map<string, ParsedPage[]>();
  for (const p of parsed) {
    const first = p.segments[0];
    const name = first !== undefined && nestedSections.has(first) ? humanize(first) : ROOT_SECTION;
    const list = sections.get(name) ?? [];
    list.push(p);
    sections.set(name, list);
  }

  const names = [...sections.keys()].sort((a, b) =>
    a === ROOT_SECTION ? -1 : b === ROOT_SECTION ? 1 : compare(a.toLowerCase(), b.toLowerCase()) || compare(a, b),
  );

  const lines: string[] = [`# ${oneLine(opts.title)}`];
  const description = oneLine(opts.description);
  if (description) lines.push("", `> ${description}`);

  for (const name of names) {
    const pages = sections.get(name)!;
    pages.sort((a, b) => compare(a.sortKey, b.sortKey) || compare(a.href, b.href));
    lines.push("", `## ${name}`, "");
    for (const p of pages) {
      const last = p.segments[p.segments.length - 1];
      const title = oneLine(p.page.title) || (last ? humanize(last) : "Home");
      const href = markdownLinks ? toMarkdownUrl(p.href) : p.href;
      const desc = oneLine(p.page.description);
      lines.push(`- [${escapeLinkText(title)}](${escapeLinkUrl(href)})${desc ? `: ${desc}` : ""}`);
    }
  }
  return lines.join("\n") + "\n";
}
