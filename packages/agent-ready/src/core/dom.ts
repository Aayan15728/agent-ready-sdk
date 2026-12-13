import { parseHTML } from "linkedom";

/** Parse an HTML string into a DOM Document (linkedom), tolerating fragments and malformed markup. */
export function parseDocument(html: string): Document {
  let source = typeof html === "string" ? html : String(html ?? "");
  // linkedom only builds a proper <html><head><body> tree when an <html> element is present.
  if (!/<html[\s>]/i.test(source)) {
    const doctype = /^\s*<!doctype[^>]*>/i.exec(source);
    if (doctype) source = source.slice(doctype[0].length);
    source = /<body[\s>]/i.test(source)
      ? `<!DOCTYPE html><html>${source}</html>`
      : `<!DOCTYPE html><html><head></head><body>${source}</body></html>`;
  }
  const { document } = parseHTML(source);
  return document as unknown as Document;
}

/** Whitespace-normalized text content. */
export function normalizedText(node: Node | null | undefined): string {
  return (node?.textContent ?? "").replace(/\s+/g, " ").trim();
}

export function removeNode(node: Node): void {
  node.parentNode?.removeChild(node);
}

/** Replace an element with its children. */
export function unwrap(el: Element): void {
  const parent = el.parentNode;
  if (!parent) return;
  while (el.firstChild) parent.insertBefore(el.firstChild, el);
  parent.removeChild(el);
}

/** Replace an element with a new element of another tag, keeping children (and optionally attributes). */
export function retag(el: Element, tag: string, keepAttributes = false): Element {
  const doc = el.ownerDocument;
  const replacement = doc.createElement(tag);
  if (keepAttributes) {
    for (const attr of Array.from(el.attributes)) replacement.setAttribute(attr.name, attr.value);
  }
  while (el.firstChild) replacement.appendChild(el.firstChild);
  el.parentNode?.replaceChild(replacement, el);
  return replacement;
}

export function all(root: ParentNode, selector: string): Element[] {
  return Array.from(root.querySelectorAll(selector));
}

/** Resolve a URL against a base, returning undefined when it cannot be resolved. */
export function resolveUrl(href: string, base: string): string | undefined {
  try {
    return new URL(href.trim(), base).href;
  } catch {
    return undefined;
  }
}
