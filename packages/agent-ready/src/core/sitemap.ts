const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function decodeXml(text: string): string {
  return text.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (match, entity: string) => {
    if (entity[0] === "#") {
      const code = entity[1] === "x" || entity[1] === "X" ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
      try {
        return String.fromCodePoint(code);
      } catch {
        return match;
      }
    }
    return ENTITIES[entity.toLowerCase()] ?? match;
  });
}

/** Namespaced <loc> elements that point at media rather than pages. */
const IGNORED_PREFIXES = new Set(["image", "video", "news"]);

/**
 * Parse a sitemap.xml (urlset or sitemap index) into absolute URLs: every page <loc>, trimmed, de-duplicated,
 * in document order. For a sitemap index the child sitemap URLs are returned as-is.
 */
export function parseSitemap(xml: string): string[] {
  const source = String(xml ?? "").replace(/<!--[\s\S]*?-->/g, "");
  const out: string[] = [];
  const seen = new Set<string>();
  const re = /<(?:([\w.-]+):)?loc(?:\s[^>]*)?>([\s\S]*?)<\/(?:[\w.-]+:)?loc\s*>/gi;
  for (const match of source.matchAll(re)) {
    const prefix = match[1]?.toLowerCase();
    if (prefix && IGNORED_PREFIXES.has(prefix)) continue;
    let value = match[2] ?? "";
    const cdata = /^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/.exec(value);
    value = cdata ? cdata[1]! : decodeXml(value);
    value = value.trim();
    if (!value) continue;
    let href: string;
    try {
      const url = new URL(value);
      if (url.protocol !== "http:" && url.protocol !== "https:") continue;
      href = url.href;
    } catch {
      continue;
    }
    if (seen.has(href)) continue;
    seen.add(href);
    out.push(href);
  }
  return out;
}
