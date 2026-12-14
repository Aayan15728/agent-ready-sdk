/// <reference path="./vendor.d.ts" />
import { Readability } from "@mozilla/readability";
import TurndownService from "turndown";
import { highlightedCodeBlock, strikethrough } from "turndown-plugin-gfm";
import { all, normalizedText, parseDocument, removeNode, resolveUrl, retag, unwrap } from "./dom";
import { extractMetaFromDocument } from "./meta";
import type { HtmlToMarkdownOptions, MarkdownResult, PageMeta } from "./types";

/** Below this many characters of text, Readability's result is considered a miss. */
const MIN_READABLE_CHARS = 200;
/** When the page has an explicit <main>, Readability must keep at least this share of its text. */
const MIN_MAIN_SHARE = 0.6;
const H1_MARKER = "data-agent-ready-h1";
const ALIGN_ATTR = "data-agent-ready-align";

/** Never content, removed everywhere before extraction. */
const ALWAYS_REMOVE = [
  "script",
  "style",
  "noscript",
  "template",
  "iframe",
  "frame",
  "frameset",
  "object",
  "embed",
  "canvas",
  "svg",
  "link",
  "meta",
  "base",
  "select",
  'input:not([type="checkbox"])',
  "title",
  "textarea",
  "dialog",
  "[hidden]",
  '[aria-hidden="true"]',
  '[role="dialog"]',
  '[role="alertdialog"]',
].join(",");

/** Page chrome, removed when we fall back to <main>/<body> instead of Readability. */
const CHROME_REMOVE = [
  "nav",
  "aside",
  '[role="navigation"]',
  '[role="banner"]',
  '[role="contentinfo"]',
  '[role="complementary"]',
  '[role="search"]',
].join(",");

/** Cookie banners, consent managers and similar overlays (matched against id + class). */
const JUNK_ID_CLASS =
  /cookie|consent|gdpr|ccpa|onetrust|cookiebot|osano|didomi|termly|truste|qc-cmp|cmp-(?:banner|container)|skip-?(?:to-?)?(?:link|content|main|nav)|newsletter-(?:popup|modal)|modal-backdrop/i;

const TRACKER_SRC =
  /facebook\.com\/tr|google-analytics\.com|googletagmanager\.com|doubleclick\.net|bat\.bing\.com|analytics\.twitter\.com|t\.co\/i\/adsct|px\.ads\.linkedin\.com|scorecardresearch\.com|quantserve\.com|\/(?:pixel|beacon|tracking|track)(?:\.gif|\.png)?(?:[?#]|$)/i;

const LAZY_SRC_ATTRS = ["data-src", "data-lazy-src", "data-original", "data-url", "data-lazy"];

/**
 * Convert a full HTML page into clean markdown for AI agents.
 * Extracts the main content (Readability, with <main>/<body> fallbacks), converts it with turndown + GFM,
 * makes every link and image absolute, and prepends YAML frontmatter (title, description, url).
 */
export function htmlToMarkdown(html: string, opts: HtmlToMarkdownOptions): MarkdownResult {
  // CRLF (Windows servers, files saved on Windows) would leave "\r" inside code blocks.
  html = html.replace(/\r\n?/g, "\n");
  const url = opts.url;
  const doc = parseDocument(html);
  const meta = extractMetaFromDocument(doc, url);
  const baseHref = doc.querySelector("base[href]")?.getAttribute("href");
  const base = (baseHref && resolveUrl(baseHref, url)) || url;

  const originalH1 = headingText(doc.querySelector("h1"));
  preClean(doc);
  for (const h1 of all(doc, "h1")) h1.setAttribute(H1_MARKER, "");

  const content = selectContent(doc);
  for (const el of all(content, `[${H1_MARKER}]`)) {
    const restored = el.tagName === "H1" ? el : retag(el, "h1", true);
    restored.removeAttribute(H1_MARKER);
  }
  prepareContent(content, base);

  let markdown = postProcess(getTurndown().turndown(content as unknown as TurndownService.Node));

  if (!hasH1(markdown)) {
    const heading = originalH1 ?? meta.title;
    if (heading) markdown = `# ${escapeHeading(heading)}${markdown ? `\n\n${markdown}` : ""}`;
  }

  markdown = markdown.trim() + "\n";
  if (opts.frontmatter !== false) markdown = buildFrontmatter(meta, url) + "\n" + markdown;
  return { markdown, meta };
}

// ---------------------------------------------------------------------------------------------------------------
// Extraction

function preClean(doc: Document): void {
  // Comments carry no content.
  removeComments(doc);
  for (const el of all(doc, ALWAYS_REMOVE)) removeNode(el);
  cleanButtons(doc);
  for (const el of all(doc.body ?? doc, "[style]")) {
    const style = (el.getAttribute("style") ?? "").replace(/\s+/g, "").toLowerCase();
    if (style.includes("display:none") || style.includes("visibility:hidden")) removeNode(el);
  }
  for (const el of all(doc.body ?? doc, "[id],[class]")) {
    if (!el.parentNode) continue; // already removed with an ancestor
    const tag = el.tagName;
    if (tag === "HTML" || tag === "BODY" || tag === "MAIN" || tag === "ARTICLE") continue;
    const idClass = `${el.getAttribute("id") ?? ""} ${el.getAttribute("class") ?? ""}`;
    if (!JUNK_ID_CLASS.test(idClass)) continue;
    // Guard against removing real content that merely mentions cookies (e.g. a recipe site).
    if (el.querySelector("h1, main, article")) continue;
    if (normalizedText(el).length > 3000) continue;
    removeNode(el);
  }
  // Readability strips presentational attributes; keep table alignment in a data attribute.
  for (const cell of all(doc, "th[align], td[align]")) {
    cell.setAttribute(ALIGN_ATTR, cell.getAttribute("align") ?? "");
  }
  for (const form of all(doc, "form")) {
    // Some frameworks (ASP.NET WebForms) wrap the whole page in a <form>: unwrap those, drop small ones.
    if (form.querySelector("h1, main, article") || normalizedText(form).length > 1000) unwrap(form);
    else removeNode(form);
  }
}

/** Accordion triggers (FAQ questions) carry content: keep their text. Other buttons ("Copy", "Menu") are noise. */
function cleanButtons(root: ParentNode): void {
  for (const button of all(root, "button")) {
    const isDisclosure = button.hasAttribute("aria-expanded") || button.hasAttribute("aria-controls");
    if (isDisclosure && normalizedText(button).length > 0) unwrap(button);
    else removeNode(button);
  }
}

function removeComments(doc: Document): void {
  const stack: Node[] = [doc];
  while (stack.length > 0) {
    const node = stack.pop()!;
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === 8) removeNode(child);
      else if (child.nodeType === 1) stack.push(child);
    }
  }
}

function selectContent(doc: Document): Element {
  const fallback = fallbackContent(doc);
  const readable = readabilityContent(doc);
  if (!readable) return fallback;

  const readableText = normalizedText(readable).length;
  const fallbackText = normalizedText(fallback).length;
  if (readableText < MIN_READABLE_CHARS && fallbackText >= readableText) return fallback;
  // Readability tends to drop data tables and code blocks on docs/pricing pages.
  if (count(fallback, "table") > count(readable, "table")) return fallback;
  if (count(fallback, "pre") > count(readable, "pre")) return fallback;
  // An explicit <main> is a strong signal: don't let Readability keep only one of its sections.
  if (fallback.tagName === "MAIN" || fallback.getAttribute("role") === "main") {
    if (readableText < fallbackText * MIN_MAIN_SHARE) return fallback;
  }
  return readable;
}

function count(root: Element, selector: string): number {
  return root.querySelectorAll(selector).length;
}

function readabilityContent(doc: Document): Element | undefined {
  try {
    const clone = doc.cloneNode(true) as Document;
    const article = new Readability<Node>(clone, {
      keepClasses: true, // keep language-xxx classes on code blocks
      disableJSONLD: true,
      serializer: (node) => node,
    }).parse();
    const content = article?.content;
    return content && content.nodeType === 1 ? (content as Element) : undefined;
  } catch {
    return undefined;
  }
}

function fallbackContent(doc: Document): Element {
  const source =
    doc.querySelector("main") ?? doc.querySelector('[role="main"]') ?? doc.body ?? doc.documentElement;
  const root = source.cloneNode(true) as Element;
  for (const el of all(root, CHROME_REMOVE)) removeNode(el);
  // Site header/footer: drop unless they belong to the content itself (inside <article>/<main>).
  for (const el of all(root, "header, footer")) {
    if (!el.parentElement?.closest("article, main, [role=main]")) removeNode(el);
  }
  return root;
}

// ---------------------------------------------------------------------------------------------------------------
// Content preparation (runs on the extracted subtree, before turndown)

function prepareContent(root: Element, base: string): void {
  // Readability or late-matched junk may still be around.
  for (const el of all(root, ALWAYS_REMOVE)) removeNode(el);
  cleanButtons(root);

  prepareCodeBlocks(root);
  prepareImages(root, base);
  prepareLinks(root, base);
  prepareTables(root);
}

function prepareCodeBlocks(root: Element): void {
  for (const pre of all(root, "pre")) {
    for (const el of all(pre, "[class]")) {
      if (/(?:^|\s)(?:line-?numbers?|linenos?|lineno|gutter)(?:\s|$)/i.test(el.getAttribute("class") ?? "")) {
        removeNode(el);
      }
    }
    for (const br of all(pre, "br")) {
      br.parentNode?.replaceChild(pre.ownerDocument.createTextNode("\n"), br);
    }
  }
}

function pickImageSrc(img: Element): string | undefined {
  const src = img.getAttribute("src")?.trim();
  if (src && !src.startsWith("data:")) return src;
  for (const attr of LAZY_SRC_ATTRS) {
    const v = img.getAttribute(attr)?.trim();
    if (v && !v.startsWith("data:")) return v;
  }
  const srcset = img.getAttribute("srcset") ?? img.getAttribute("data-srcset");
  const first = srcset?.split(",")[0]?.trim().split(/\s+/)[0];
  if (first && !first.startsWith("data:")) return first;
  return undefined;
}

function isTrackingPixel(img: Element, src: string): boolean {
  const w = Number.parseInt(img.getAttribute("width") ?? "", 10);
  const h = Number.parseInt(img.getAttribute("height") ?? "", 10);
  if ((!Number.isNaN(w) && w <= 1) || (!Number.isNaN(h) && h <= 1)) return true;
  const style = (img.getAttribute("style") ?? "").replace(/\s+/g, "").toLowerCase();
  if (/(?:^|;)(?:width|height):[01]px/.test(style)) return true;
  return TRACKER_SRC.test(src);
}

function prepareImages(root: Element, base: string): void {
  for (const source of all(root, "picture source")) removeNode(source);
  for (const img of all(root, "img")) {
    const raw = pickImageSrc(img);
    const abs = raw ? resolveUrl(raw, base) : undefined;
    if (!abs || !/^https?:/i.test(abs) || isTrackingPixel(img, abs)) {
      removeNode(img);
      continue;
    }
    img.setAttribute("src", abs);
    const alt = img.getAttribute("alt");
    if (alt != null) img.setAttribute("alt", alt.replace(/\s+/g, " ").trim());
  }
}

const ANCHOR_GLYPHS = new Set(["#", "¶", "§", "🔗", "link", "permalink", "anchor"]);

function isPermalinkAnchor(a: Element): boolean {
  const href = (a.getAttribute("href") ?? "").trim();
  const text = normalizedText(a);
  return href.startsWith("#") && (text === "" || ANCHOR_GLYPHS.has(text.toLowerCase())) && !a.querySelector("img");
}

/** Text of a heading without its permalink anchor ("#", "¶"). */
function headingText(h: Element | null): string | undefined {
  if (!h) return undefined;
  const clone = h.cloneNode(true) as Element;
  for (const a of all(clone, "a")) if (isPermalinkAnchor(a)) removeNode(a);
  return normalizedText(clone) || undefined;
}

function prepareLinks(root: Element, base: string): void {
  for (const a of all(root, "a")) {
    const href = (a.getAttribute("href") ?? "").trim();
    const text = normalizedText(a);
    const hasMedia = a.querySelector("img") != null;

    // Heading permalink anchors ("#", "¶") add noise.
    if (isPermalinkAnchor(a)) {
      removeNode(a);
      continue;
    }
    if (!text && !hasMedia) {
      removeNode(a);
      continue;
    }
    if (!href || href === "#" || /^javascript:/i.test(href)) {
      unwrap(a);
      continue;
    }
    const abs = resolveUrl(href, base);
    if (!abs) {
      unwrap(a);
      continue;
    }
    a.setAttribute("href", abs);
    // turndown renders title="..." after the URL; keep links clean.
    a.removeAttribute("title");
  }
}

/** Tables are rendered by our own GFM rule; here we only drop layout tables and empty ones. */
function prepareTables(root: Element): void {
  // Innermost first, so nested layout tables unwrap cleanly.
  for (const table of all(root, "table").reverse()) {
    const role = table.getAttribute("role");
    const isLayout = role === "presentation" || role === "none" || table.querySelector("table") != null;
    if (isLayout) {
      for (const el of all(table, "td, th")) retag(el, "div");
      for (const el of all(table, "tr, thead, tbody, tfoot, caption")) unwrap(el);
      retag(table, "div");
      continue;
    }
    if (tableRows(table).length === 0) removeNode(table);
  }
}

function tableRows(table: Element): Element[] {
  const rows: Element[] = [];
  for (const child of Array.from(table.children)) {
    if (child.tagName === "TR") rows.push(child);
    else if (child.tagName === "THEAD" || child.tagName === "TBODY" || child.tagName === "TFOOT") {
      for (const tr of Array.from(child.children)) if (tr.tagName === "TR") rows.push(tr);
    }
  }
  return rows.filter((tr) => Array.from(tr.children).some((c) => c.tagName === "TD" || c.tagName === "TH"));
}

// ---------------------------------------------------------------------------------------------------------------
// Turndown

let turndownInstance: TurndownService | undefined;

function getTurndown(): TurndownService {
  if (turndownInstance) return turndownInstance;
  const td = new TurndownService({
    headingStyle: "atx",
    hr: "---",
    bulletListMarker: "-",
    codeBlockStyle: "fenced",
    fence: "```",
    emDelimiter: "_",
    strongDelimiter: "**",
    linkStyle: "inlined",
  });
  // From the GFM plugin we use strikethrough (overridden below to emit "~~") and highlightedCodeBlock.
  // The plugin's `tables` rule relies on HTMLTableElement.rows (missing in linkedom) and keeps header-less tables
  // as raw HTML, so tables use our own GFM rule below.
  td.use([highlightedCodeBlock, strikethrough]);

  // The plugin's taskListItems reads `node.checked`, which linkedom does not reflect from the attribute.
  td.addRule("agentReadyTaskListItem", {
    filter: (node) =>
      node.nodeName === "INPUT" &&
      (node.getAttribute("type") ?? "").toLowerCase() === "checkbox" &&
      node.parentNode?.nodeName === "LI",
    replacement: (_content, node) => ((node as Element).hasAttribute("checked") ? "[x] " : "[ ] "),
  });

  td.addRule("agentReadyStrikethrough", {
    filter: ["del", "s", "strike"] as TurndownService.Filter,
    replacement: (content) => (content.trim() ? `~~${content}~~` : ""),
  });

  // Same as turndown's listItem rule, but "- item" instead of "-   item" (fewer tokens, still CommonMark).
  td.addRule("agentReadyListItem", {
    filter: "li",
    replacement: (content, node, options) => {
      let prefix = `${options.bulletListMarker ?? "-"} `;
      const parent = node.parentNode as Element | null;
      if (parent?.nodeName === "OL") {
        const start = parent.getAttribute("start");
        const index = Array.prototype.indexOf.call(parent.children, node);
        prefix = `${start ? Number(start) + index : index + 1}. `;
      }
      const isParagraph = /\n$/.test(content);
      let body = content.replace(/^\n+/, "").replace(/\n+$/, "") + (isParagraph ? "\n" : "");
      body = body.replace(/^(\[[ x]\]) +/, "$1 "); // task list checkbox followed by source whitespace
      body = body.replace(/\n/gm, "\n" + " ".repeat(prefix.length));
      return prefix + body + (node.nextSibling ? "\n" : "");
    },
  });

  td.addRule("agentReadyCodeBlock", {
    filter: (node) => node.nodeName === "PRE",
    replacement: (_content, node) => {
      const el = node as unknown as Element;
      const code = (el.textContent ?? "").replace(/^\n/, "").replace(/\s+$/, "");
      if (!code) return "";
      const language = codeLanguage(el);
      let fenceSize = 3;
      for (const m of code.matchAll(/^\s*(`{3,})/gm)) fenceSize = Math.max(fenceSize, m[1]!.length + 1);
      const fence = "`".repeat(fenceSize);
      return `\n\n${fence}${language}\n${code}\n${fence}\n\n`;
    },
  });

  td.addRule("agentReadyTable", {
    filter: (node) => node.nodeName === "TABLE",
    replacement: (_content, node) => renderTable(node as unknown as Element, td),
  });

  td.addRule("agentReadyFigcaption", {
    filter: (node) => node.nodeName === "FIGCAPTION",
    replacement: (content) => (content.trim() ? `\n\n${content.trim()}\n\n` : ""),
  });

  turndownInstance = td;
  return td;
}

const LANGUAGE_CLASS = /(?:^|\s)(?:language|lang|highlight-source|highlight-text|brush:?)-?([\w+#.-]+)/i;

function codeLanguage(pre: Element): string {
  const candidates: (Element | null)[] = [pre.querySelector("code"), pre, pre.parentElement];
  for (const el of candidates) {
    if (!el) continue;
    const attr = el.getAttribute("data-language") ?? el.getAttribute("data-lang");
    if (attr && /^[\w+#.-]+$/.test(attr.trim())) return normalizeLanguage(attr.trim());
    const m = LANGUAGE_CLASS.exec(el.getAttribute("class") ?? "");
    if (m?.[1]) return normalizeLanguage(m[1]);
  }
  return "";
}

function normalizeLanguage(lang: string): string {
  const l = lang.toLowerCase();
  return l === "none" || l === "plaintext" || l === "plain" ? "text" : l;
}

function renderTable(table: Element, td: TurndownService): string {
  const rows = tableRows(table);
  if (rows.length === 0) return "";

  const grid: string[][] = [];
  const aligns: string[] = [];
  rows.forEach((tr, i) => {
    const cells: string[] = [];
    for (const cell of Array.from(tr.children)) {
      if (cell.tagName !== "TD" && cell.tagName !== "TH") continue;
      const text = cellMarkdown(cell, td);
      const span = Math.min(Math.max(Number.parseInt(cell.getAttribute("colspan") ?? "1", 10) || 1, 1), 20);
      if (i === 0) {
        const align = (
          cell.getAttribute("align") ??
          cell.getAttribute(ALIGN_ATTR) ??
          /text-align:\s*(left|right|center)/i.exec(cell.getAttribute("style") ?? "")?.[1] ??
          ""
        ).toLowerCase();
        for (let s = 0; s < span; s++) aligns.push(align);
      }
      cells.push(text);
      for (let s = 1; s < span; s++) cells.push("");
    }
    grid.push(cells);
  });

  const width = Math.max(...grid.map((r) => r.length));
  if (width === 0) return "";
  const line = (cells: string[]) => {
    const padded = [...cells];
    while (padded.length < width) padded.push("");
    return `| ${padded.join(" | ")} |`;
  };
  const separator = Array.from({ length: width }, (_, i) => {
    const a = aligns[i];
    return a === "center" ? ":---:" : a === "right" ? "---:" : a === "left" ? ":---" : "---";
  });

  // GFM needs a header row: use the first row (whether or not it is made of <th>).
  const [header, ...body] = grid;
  const out = [line(header!), `| ${separator.join(" | ")} |`, ...body.map(line)];

  const caption = normalizedText(Array.from(table.children).find((c) => c.tagName === "CAPTION"));
  return `\n\n${caption ? `${caption}\n\n` : ""}${out.join("\n")}\n\n`;
}

function cellMarkdown(cell: Element, td: TurndownService): string {
  if (!normalizedText(cell) && !cell.querySelector("img")) return "";
  const md = td.turndown(cell as unknown as TurndownService.Node);
  return md
    .replace(/\n+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/\|/g, "\\|")
    .trim();
}

// ---------------------------------------------------------------------------------------------------------------
// Markdown post-processing

/** Apply a transform to the parts of a markdown document that are outside fenced code blocks. */
function mapOutsideFences(markdown: string, fn: (chunk: string) => string): string {
  const lines = markdown.split("\n");
  const out: string[] = [];
  let buffer: string[] = [];
  let fence: string | undefined;
  const flush = () => {
    if (buffer.length) out.push(fn(buffer.join("\n")));
    buffer = [];
  };
  for (const line of lines) {
    const m = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fence === undefined) {
      if (m) {
        flush();
        fence = m[1];
        out.push(line);
      } else buffer.push(line);
    } else {
      out.push(line);
      if (m && m[1]!.startsWith(fence) && line.trim() === m[1]) fence = undefined;
    }
  }
  flush();
  return out.join("\n");
}

function postProcess(markdown: string): string {
  return mapOutsideFences(markdown, (chunk) =>
    chunk
      // Empty links that survived (e.g. links wrapping only whitespace or removed images).
      .replace(/(^|[^!\\])\[\s*\]\([^)]*\)/g, "$1")
      // Trailing spaces, except markdown hard breaks (two spaces).
      .replace(/[ \t]+$/gm, (m) => (m === "  " ? m : ""))
      // Lines left with only whitespace.
      .replace(/^[ \t]+$/gm, "")
      // Collapse 3+ blank lines.
      .replace(/\n{3,}/g, "\n\n"),
  )
    .replace(/\n{3,}(?=```|~~~)/g, "\n\n")
    .trim();
}

function hasH1(markdown: string): boolean {
  let found = false;
  mapOutsideFences(markdown, (chunk) => {
    if (/^# \S/m.test(chunk)) found = true;
    return chunk;
  });
  return found;
}

function escapeHeading(text: string): string {
  return text.replace(/\s+/g, " ").replace(/([\\`*_[\]<>])/g, "\\$1").trim();
}

// ---------------------------------------------------------------------------------------------------------------
// Frontmatter

/** Quote a string as a YAML double-quoted scalar (also valid JSON). */
export function yamlString(value: string): string {
  let out = '"';
  for (const ch of value) {
    const code = ch.codePointAt(0)!;
    if (ch === "\\") out += "\\\\";
    else if (ch === '"') out += '\\"';
    else if (ch === "\n") out += "\\n";
    else if (ch === "\r") out += "\\r";
    else if (ch === "\t") out += "\\t";
    else if (code < 0x20 || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029 || code === 0xfeff) {
      out += "\\u" + code.toString(16).padStart(4, "0");
    } else out += ch;
  }
  return out + '"';
}

function buildFrontmatter(meta: PageMeta, url: string): string {
  const lines = ["---"];
  if (meta.title) lines.push(`title: ${yamlString(meta.title)}`);
  if (meta.description) lines.push(`description: ${yamlString(meta.description)}`);
  lines.push(`url: ${yamlString(meta.canonical ?? url)}`);
  lines.push("---");
  return lines.join("\n") + "\n";
}
