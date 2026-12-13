import { isExcluded, readBasePath, readRuntimeConfig } from "./config.js";

export interface AgentLinksProps {
  /** Path of the current page, e.g. "/" or "/blog/hello". */
  path: string;
}

/** Markdown twin URL of a page path: "/" -> "/index.md", "/blog/" -> "/blog.md". */
export function markdownHref(path: string, basePath = ""): string {
  let p = (path || "/").split(/[?#]/, 1)[0] ?? "/";
  if (!p.startsWith("/")) p = `/${p}`;
  p = p.replace(/\/+$/, "");
  return `${basePath}${p === "" ? "/index" : p}.md`;
}

/**
 * Server component: `<link rel="alternate" type="text/markdown" href="/page.md">`. React 19 hoists
 * `<link>` into the document head wherever it is rendered. Renders nothing for excluded paths.
 */
export function AgentLinks({ path }: AgentLinksProps) {
  const config = readRuntimeConfig("http://localhost/");
  const normalized = (path || "/").startsWith("/") ? path || "/" : `/${path}`;
  if (isExcluded(normalized.split(/[?#]/, 1)[0] ?? "/", config.exclude)) return null;
  const page = normalized.split(/[?#]/, 1)[0] ?? "/";
  // With the .md suffix off, the markdown is reached by Accept negotiation on the page URL itself.
  const href = config.markdown.suffix ? markdownHref(normalized, readBasePath()) : `${readBasePath()}${page}`;
  return <link rel="alternate" type="text/markdown" href={href} />;
}
