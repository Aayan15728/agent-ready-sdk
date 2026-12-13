/** Metadata extracted from a page's <head>. Keys are omitted when the page does not provide them. */
export interface PageMeta {
  title?: string;
  description?: string;
  /** Absolute canonical URL (from <link rel="canonical">). */
  canonical?: string;
  /** Value of <html lang>. */
  lang?: string;
}

export interface MarkdownResult {
  markdown: string;
  meta: PageMeta;
}

export interface HtmlToMarkdownOptions {
  /** Absolute URL of the page: used to make links/images absolute and as the canonical fallback. */
  url: string;
  /** Prepend YAML frontmatter (title, description, url). Default true. */
  frontmatter?: boolean;
}

export interface LlmsPage {
  url: string;
  title?: string;
  description?: string;
}

export interface BuildLlmsTxtOptions {
  title: string;
  description?: string;
  pages: LlmsPage[];
  /** Link to the markdown version of each page (`/` -> `/index.md`, `/a/b` -> `/a/b.md`). Default true. */
  markdownLinks?: boolean;
}
