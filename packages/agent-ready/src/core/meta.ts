import { normalizedText, parseDocument, resolveUrl } from "./dom";
import type { PageMeta } from "./types";

function clean(value: string | null | undefined): string | undefined {
  if (value == null) return undefined;
  const v = value.replace(/\s+/g, " ").trim();
  return v.length > 0 ? v : undefined;
}

/** Read a <meta> by name or property (case-insensitive). */
function metaContent(doc: Document, key: string): string | undefined {
  for (const el of Array.from(doc.querySelectorAll("meta"))) {
    const name = (el.getAttribute("name") ?? el.getAttribute("property") ?? "").trim().toLowerCase();
    if (name === key) {
      const content = clean(el.getAttribute("content"));
      if (content) return content;
    }
  }
  return undefined;
}

/** Extract page metadata from an already-parsed document. */
export function extractMetaFromDocument(doc: Document, url: string): PageMeta {
  const meta: PageMeta = {};

  const title = metaContent(doc, "og:title") ?? clean(normalizedText(doc.querySelector("title")));
  if (title) meta.title = title;

  const description = metaContent(doc, "description") ?? metaContent(doc, "og:description");
  if (description) meta.description = description;

  for (const link of Array.from(doc.querySelectorAll("link[rel]"))) {
    const rels = (link.getAttribute("rel") ?? "").toLowerCase().split(/\s+/);
    const href = link.getAttribute("href");
    if (rels.includes("canonical") && href && href.trim()) {
      const abs = resolveUrl(href, url);
      if (abs && /^https?:/i.test(abs)) {
        meta.canonical = abs;
        break;
      }
    }
  }

  const lang = clean(doc.documentElement?.getAttribute("lang"));
  if (lang) meta.lang = lang;

  return meta;
}

/**
 * Extract title (og:title > <title>), description (meta description > og:description),
 * canonical (absolute) and lang (<html lang>) from a page.
 */
export function extractMeta(html: string, url: string): PageMeta {
  return extractMetaFromDocument(parseDocument(html), url);
}
