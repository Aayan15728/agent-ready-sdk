/** Small regex-based HTML helpers for `check`. Raw HTML only: no DOM, no JS. */

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  mdash: "—",
  ndash: "–",
  hellip: "…",
  copy: "©",
};

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, code: string) => {
    if (code[0] === "#") {
      const n = code[1] === "x" || code[1] === "X" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[code.toLowerCase()] ?? m;
  });
}

export function collapseWhitespace(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

/** Text a non-JS client sees: body text without script/style/noscript/template/svg/head and tags. */
export function visibleTextFromHtml(html: string): string {
  let s = html.replace(/<!--[\s\S]*?-->/g, " ");
  s = s.replace(/<head\b[\s\S]*?<\/head>/gi, " ");
  s = s.replace(/<(script|style|noscript|template|svg|iframe|object)\b[\s\S]*?<\/\1\s*>/gi, " ");
  s = s.replace(/<(?:br|p|div|li|tr|h[1-6]|section|article|header|footer)\b[^>]*>/gi, " ");
  s = s.replace(/<[^>]*>/g, " ");
  return collapseWhitespace(decodeEntities(s));
}

/** Parsed `<script type="application/ld+json">` blocks. */
export function findJsonLd(html: string): { count: number; valid: number; types: string[] } {
  const re = /<script\b[^>]*\btype\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script\s*>/gi;
  let count = 0;
  let valid = 0;
  const types = new Set<string>();
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    count++;
    try {
      const data: unknown = JSON.parse(m[1]!.trim());
      valid++;
      collectTypes(data, types);
    } catch {
      // invalid JSON-LD
    }
  }
  return { count, valid, types: [...types] };
}

function collectTypes(data: unknown, types: Set<string>, depth = 0): void {
  if (depth > 3 || data === null || typeof data !== "object") return;
  if (Array.isArray(data)) {
    for (const d of data) collectTypes(d, types, depth + 1);
    return;
  }
  const obj = data as Record<string, unknown>;
  const t = obj["@type"];
  if (typeof t === "string") types.add(t);
  else if (Array.isArray(t)) for (const x of t) if (typeof x === "string") types.add(x);
  if (Array.isArray(obj["@graph"])) collectTypes(obj["@graph"], types, depth + 1);
}

function attr(tag: string, name: string): string | undefined {
  const m = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag);
  return m ? (m[1] ?? m[2] ?? m[3]) : undefined;
}

/** href of `<link rel="alternate" type="text/markdown">` in the HTML, if any. */
export function findMarkdownLinkTag(html: string): string | undefined {
  const re = /<link\b[^>]*>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const tag = m[0];
    const rel = (attr(tag, "rel") ?? "").toLowerCase().split(/\s+/);
    const type = (attr(tag, "type") ?? "").toLowerCase();
    if (rel.includes("alternate") && type.startsWith("text/markdown")) return attr(tag, "href") ?? "";
  }
  return undefined;
}

/** Target of a `Link: <...>; rel="alternate"; type="text/markdown"` header, if any. */
export function findMarkdownLinkHeader(header: string | null): string | undefined {
  if (!header) return undefined;
  // Split on commas that start a new <uri>.
  for (const part of header.split(/,(?=\s*<)/)) {
    const m = /^\s*<([^>]*)>(.*)$/.exec(part);
    if (!m) continue;
    const params = m[2]!.toLowerCase();
    const rel = /;\s*rel\s*=\s*"?([^";]*)"?/.exec(params)?.[1]?.split(/\s+/) ?? [];
    const type = /;\s*type\s*=\s*"?([^";]*)"?/.exec(params)?.[1] ?? "";
    if (rel.includes("alternate") && type.trim().startsWith("text/markdown")) return m[1]!;
  }
  return undefined;
}

export function looksLikeHtml(body: string): boolean {
  const head = body.slice(0, 2000).trimStart().toLowerCase();
  if (head.startsWith("<!doctype html") || head.startsWith("<html") || head.startsWith("<head") || head.startsWith("<body"))
    return true;
  return /<(?:html|head|body)\b/i.test(body.slice(0, 5000));
}

/** Heuristic: text that is markdown rather than HTML. */
export function looksLikeMarkdown(body: string): boolean {
  if (!body.trim() || looksLikeHtml(body)) return false;
  const sample = body.slice(0, 20000);
  const signals = [
    /^#{1,6}\s+\S/m, // headings
    /\[[^\]\n]+\]\([^)\s]+\)/, // links
    /^\s*[-*+]\s+\S/m, // bullet lists
    /^\s*\d+\.\s+\S/m, // numbered lists
    /^---\s*$[\s\S]*?^---\s*$/m, // frontmatter
    /^```/m, // code fences
  ];
  const hits = signals.filter((re) => re.test(sample)).length;
  // Mostly-tag bodies are HTML fragments, not markdown.
  const tagCount = (sample.match(/<\/?[a-z][^>]*>/gi) ?? []).length;
  return hits >= 1 && tagCount < 20;
}

export function isMarkdownContentType(contentType: string | null): boolean {
  const ct = (contentType ?? "").toLowerCase();
  return ct.startsWith("text/markdown") || ct.startsWith("text/x-markdown");
}
