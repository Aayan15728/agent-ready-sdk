import { CACHE_CONTROL, FETCH_TIMEOUT_MS } from "./config.js";
import { INTERNAL_HEADER } from "./types.js";

export interface FetchedPage {
  status: number;
  contentType: string;
  body: string;
  /** Upstream Cache-Control, if any. */
  cacheControl: string | null;
  /** True for 2xx responses whose content type is HTML. */
  isHtml: boolean;
}

const MAX_REDIRECTS = 5;
/** Pages above this size are not converted (protects memory and the event loop). */
export const MAX_PAGE_BYTES = 5 * 1024 * 1024;

async function readCapped(res: Response): Promise<string | null> {
  const declared = Number(res.headers.get("content-length") ?? 0);
  if (declared > MAX_PAGE_BYTES) {
    await res.body?.cancel().catch(() => undefined);
    return null;
  }
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_PAGE_BYTES) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

/**
 * Fetches `url` (which must be on `origin`) with the internal loop-prevention header. Redirects are
 * followed manually and only while they stay on the same origin; anything else resolves to null.
 * Network errors and the timeout also resolve to null.
 */
export async function fetchSameOrigin(
  url: URL,
  origin: string,
  accept: string,
  timeoutMs = FETCH_TIMEOUT_MS,
  extraHeaders: Record<string, string> = {},
): Promise<FetchedPage | null> {
  if (url.origin !== origin) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let current = url;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const res = await fetch(current, {
        method: "GET",
        headers: { ...extraHeaders, accept, [INTERNAL_HEADER]: "1", "user-agent": "agent-ready" },
        redirect: "manual",
        cache: "no-store",
        signal: controller.signal,
      });
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get("location");
        await res.body?.cancel().catch(() => undefined);
        const next = location ? new URL(location, current) : null;
        // A redirect off the site (a login page, another domain): the page is not public here.
        if (!next || next.origin !== origin) return { status: res.status, contentType: "", body: "", cacheControl: null, isHtml: false };
        current = next;
        continue;
      }
      // An opaque redirect (some fetch implementations with redirect: "manual") cannot be inspected.
      if (res.type === "opaqueredirect" || res.status === 0) return null;
      const contentType = res.headers.get("content-type") ?? "";
      const body = await readCapped(res);
      if (body === null) return null;
      return {
        status: res.status,
        contentType,
        body,
        cacheControl: res.headers.get("cache-control"),
        isHtml: res.ok && /\b(?:text\/html|application\/xhtml\+xml)\b/i.test(contentType),
      };
    }
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Runs `fn` over `items` with at most `limit` in flight; preserves input order in the result. */
export async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i] as T, i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(Math.max(1, limit), items.length) }, worker));
  return results;
}

export function textResponse(body: string, contentType: string, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(body, {
    status,
    headers: {
      "Content-Type": contentType,
      "Cache-Control": status === 200 ? CACHE_CONTROL : "public, s-maxage=60",
      ...extra,
    },
  });
}

/**
 * Decides whether an Accept header asks for markdown.
 * - "unspecified": no text/markdown entry at all (e.g. `/page.md` from a browser, opted-in bots).
 * - "markdown": text/markdown has q > 0 and beats text/html. An explicit text/html with the same q only
 *   loses if it is listed after text/markdown; wildcards (text/* and the any-type wildcard) never beat an
 *   explicit markdown entry with the same q. So `text/markdown, text/html;q=0.9` -> markdown.
 * - "html": otherwise (`text/markdown;q=0`, `text/html, text/markdown;q=0.5`, `text/html, text/markdown`).
 */
export function acceptPreference(accept: string | null | undefined): "markdown" | "html" | "unspecified" {
  if (!accept) return "unspecified";
  const entries = accept.split(",").map((part, index) => {
    const [type = "", ...params] = part.trim().split(";");
    let q = 1;
    for (const p of params) {
      const [k, v] = p.split("=").map((s) => s.trim());
      if (k?.toLowerCase() === "q" && v !== undefined) {
        const n = Number(v);
        q = Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 1;
      }
    }
    return { type: type.trim().toLowerCase(), q, index };
  });
  const md = entries.filter((e) => e.type === "text/markdown" || e.type === "text/x-markdown");
  if (md.length === 0) return "unspecified";
  const bestMd = md.reduce((a, b) => (b.q > a.q ? b : a));
  if (bestMd.q <= 0) return "html";
  const html = entries.filter((e) => e.type === "text/html");
  if (html.length > 0) {
    const bestHtml = html.reduce((a, b) => (b.q > a.q ? b : a));
    if (bestHtml.q > bestMd.q) return "html";
    if (bestHtml.q === bestMd.q && bestHtml.index < bestMd.index) return "html";
    return "markdown";
  }
  const wildcard = entries.filter((e) => e.type === "text/*" || e.type === "*/*");
  const bestWild = wildcard.reduce((q, e) => Math.max(q, e.q), 0);
  return bestWild > bestMd.q ? "html" : "markdown";
}
