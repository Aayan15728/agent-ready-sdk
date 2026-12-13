import { vi } from "vitest";

export interface FakePage {
  status?: number;
  type?: string;
  body?: string;
  location?: string;
  cacheControl?: string;
}

export interface FetchCall {
  url: string;
  headers: Record<string, string>;
  redirect?: string;
}

/** Stubs global fetch with a fake site keyed by pathname+search (or pathname). Records every call. */
export function fakeSite(pages: Record<string, FakePage | (() => FakePage | Promise<FakePage>)>) {
  const calls: FetchCall[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    calls.push({ url: url.href, headers, redirect: init?.redirect });
    const entry = pages[url.pathname + url.search] ?? pages[url.pathname];
    const page = typeof entry === "function" ? await entry() : entry;
    if (!page) return new Response("<h1>404</h1>", { status: 404, headers: { "content-type": "text/html" } });
    const h: Record<string, string> = { "content-type": page.type ?? "text/html; charset=utf-8" };
    if (page.location) h.location = page.location;
    if (page.cacheControl) h["cache-control"] = page.cacheControl;
    return new Response(page.body ?? "", { status: page.status ?? 200, headers: h });
  });
  vi.stubGlobal("fetch", fetchMock);
  return { calls, fetchMock };
}

export function html(title: string, body: string, description = ""): string {
  return `<!doctype html><html lang="en"><head><title>${title}</title>${
    description ? `<meta name="description" content="${description}">` : ""
  }</head><body><main><h1>${title}</h1>${body}</main></body></html>`;
}
