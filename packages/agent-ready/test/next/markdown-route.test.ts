import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET, pagePathFromParams } from "../../src/next/markdown-route.js";
import { acceptPreference } from "../../src/next/http.js";
import { CONFIG_ENV, INTERNAL_HEADER } from "../../src/next/types.js";
import { fakeSite, html } from "./site.js";

const ORIGIN = "http://localhost:3000";
const SITE = "https://example.com";

function req(path: string, headers: Record<string, string> = {}) {
  return new Request(`${ORIGIN}${path}`, { headers });
}
const ctx = (path?: string[]) => ({ params: Promise.resolve(path === undefined ? {} : { path }) });

beforeEach(() => {
  process.env[CONFIG_ENV] = JSON.stringify({
    siteUrl: SITE,
    exclude: ["/api/**", "/agent-ready/**", "/_next/**", "/dashboard/**"],
    serveMarkdownToBots: [],
    linkHeader: true,
  });
});
afterEach(() => {
  delete process.env[CONFIG_ENV];
  delete process.env.AGENT_READY_BASE_PATH;
  vi.unstubAllGlobals();
});

describe("pagePathFromParams", () => {
  it("builds encoded paths", () => {
    expect(pagePathFromParams(undefined)).toBe("/");
    expect(pagePathFromParams([])).toBe("/");
    expect(pagePathFromParams(["index"])).toBe("/");
    expect(pagePathFromParams(["blog", "hello"])).toBe("/blog/hello");
    expect(pagePathFromParams(["blog", "my post"])).toBe("/blog/my%20post");
    expect(pagePathFromParams(["v1.2", "notes"])).toBe("/v1.2/notes");
    expect(pagePathFromParams("a/b")).toBe("/a/b");
  });

  it("rejects traversal, empty segments, encoded tricks and absolute URLs", () => {
    for (const bad of [
      [".."],
      ["blog", "..", "admin"],
      ["."],
      ["blog", ""],
      ["", "evil.com"],
      ["%2e%2e"],
      ["%2E%2E", "etc"],
      ["a%2Fb"],
      ["a%5Cb"],
      ["a\\b"],
      ["a/b"],
      ["%252e%252e"].map(decodeURIComponent),
      ["https:", "", "evil.com"],
      ["https:", "evil.com"],
      ["javascript:alert(1)"],
      ["a\u0000b"],
    ]) {
      expect(pagePathFromParams(bad), JSON.stringify(bad)).toBeNull();
    }
  });
});

describe("GET /agent-ready/[[...path]]", () => {
  it("refuses requests made to the internal URL directly (only rewrites reach it)", async () => {
    const res = await GET(new Request(`${ORIGIN}/agent-ready/blog/hello`, { headers: { accept: "text/markdown" } }), ctx(["blog", "hello"]));
    expect(res.status).toBe(404);
  });

  it("converts the same-origin HTML page to markdown with the right headers", async () => {
    const { calls } = fakeSite({ "/blog/hello": { body: html("Hello world", "<p>Some <strong>content</strong> here.</p>", "A post") } });
    const res = await GET(req("/blog/hello", { accept: "text/markdown" }), ctx(["blog", "hello"]));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
    expect(res.headers.get("vary")).toBe("Accept");
    expect(res.headers.get("cache-control")).toBe("public, s-maxage=3600, stale-while-revalidate=86400");
    expect(res.headers.get("link")).toBe('<https://example.com/blog/hello>; rel="canonical"');
    expect(res.headers.get("x-robots-tag")).toBeNull();
    const body = await res.text();
    expect(body).toContain("Hello world");
    expect(body).toContain("**content**");
    expect(res.headers.get("x-markdown-tokens")).toBe(String(Math.round(body.length / 4)));

    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`${ORIGIN}/blog/hello`);
    expect(calls[0]!.headers[INTERNAL_HEADER]).toBe("1");
    expect(calls[0]!.headers.accept).toBe("text/html");
    expect(calls[0]!.redirect).toBe("manual");
  });

  it("serves the home page for undefined params", async () => {
    const { calls } = fakeSite({ "/": { body: html("Home", "<p>Welcome</p>") } });
    const res = await GET(req("/?agent-ready-md=1"), ctx());
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("Welcome");
    expect(res.headers.get("link")).toBe('<https://example.com/>; rel="canonical"');
    expect(calls[0]!.url).toBe(`${ORIGIN}/`);
  });

  it("forwards the page query string but not the internal flag", async () => {
    const { calls } = fakeSite({ "/search": { body: html("Search", "<p>x</p>") } });
    await GET(req("/search?q=cats&agent-ready-md=1"), ctx(["search"]));
    expect(calls[0]!.url).toBe(`${ORIGIN}/search?q=cats`);
  });

  it("404s on traversal / absolute URLs / excluded paths without fetching", async () => {
    const { fetchMock } = fakeSite({});
    for (const path of [["..", "etc"], ["https:", "", "evil.com"], ["dashboard"], ["dashboard", "team"], ["api", "x"], ["agent-ready", "x"], ["_next", "static"]]) {
      const res = await GET(req("/x"), ctx(path));
      expect(res.status, path.join("/")).toBe(404);
      expect(res.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("404s when the upstream page is missing or not HTML, 502s (uncached) when it errors", async () => {
    fakeSite({
      "/data": { type: "application/json", body: "{}" },
      "/broken": { status: 500, body: "<h1>err</h1>" },
    });
    expect((await GET(req("/missing"), ctx(["missing"]))).status).toBe(404);
    expect((await GET(req("/data"), ctx(["data"]))).status).toBe(404);
    const missing = await GET(req("/missing"), ctx(["missing"]));
    expect(await missing.text()).toMatch(/^# Not found[\s\S]*sitemap\.md/);
    const res = await GET(req("/broken"), ctx(["broken"]));
    expect(res.status).toBe(502);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("follows same-origin redirects only", async () => {
    const { calls } = fakeSite({
      "/old": { status: 308, location: "/new" },
      "/new": { body: html("New page", "<p>moved</p>") },
      "/out": { status: 302, location: "https://evil.example.org/x" },
    });
    const ok = await GET(req("/old"), ctx(["old"]));
    expect(ok.status).toBe(200);
    expect(await ok.text()).toContain("moved");
    expect(calls.map((c) => c.url)).toEqual([`${ORIGIN}/old`, `${ORIGIN}/new`]);
    expect(calls.every((c) => c.headers[INTERNAL_HEADER] === "1")).toBe(true);

    const bad = await GET(req("/out"), ctx(["out"]));
    expect(bad.status).toBe(404);
    expect(calls.some((c) => c.url.includes("evil"))).toBe(false);
  });

  it("gives up on redirect loops and network errors", async () => {
    fakeSite({ "/a": { status: 307, location: "/b" }, "/b": { status: 307, location: "/a" } });
    expect((await GET(req("/a"), ctx(["a"]))).status).toBe(502);
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("fetch failed"); }));
    expect((await GET(req("/a"), ctx(["a"]))).status).toBe(502);
  });

  it("aborts slow upstream fetches", async () => {
    vi.useFakeTimers();
    try {
      vi.stubGlobal(
        "fetch",
        vi.fn((_url: unknown, init?: RequestInit) =>
          new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("aborted")))),
        ),
      );
      const pending = GET(req("/slow"), ctx(["slow"]));
      await vi.advanceTimersByTimeAsync(10_000);
      expect((await pending).status).toBe(502);
    } finally {
      vi.useRealTimers();
    }
  });

  it("uses basePath for the upstream fetch", async () => {
    process.env.AGENT_READY_BASE_PATH = "/docs";
    const { calls } = fakeSite({ "/docs/intro": { body: html("Intro", "<p>hi</p>") } });
    const res = await GET(req("/docs/intro"), ctx(["intro"]));
    expect(res.status).toBe(200);
    expect(calls[0]!.url).toBe(`${ORIGIN}/docs/intro`);
  });

  it("falls back to the request origin when withAgent config is missing", async () => {
    delete process.env[CONFIG_ENV];
    fakeSite({ "/x": { body: html("X", "<p>x</p>") } });
    const res = await GET(req("/x"), ctx(["x"]));
    expect(res.headers.get("link")).toBe(`<${ORIGIN}/x>; rel="canonical"`);
  });
});

describe("Accept negotiation (q-values)", () => {
  it("acceptPreference", () => {
    expect(acceptPreference(null)).toBe("unspecified");
    expect(acceptPreference("text/html,application/xhtml+xml,*/*;q=0.8")).toBe("unspecified");
    expect(acceptPreference("text/markdown")).toBe("markdown");
    expect(acceptPreference("text/markdown, text/html;q=0.9")).toBe("markdown");
    expect(acceptPreference("text/markdown, text/html, */*")).toBe("markdown");
    expect(acceptPreference("text/markdown, */*")).toBe("markdown");
    expect(acceptPreference("text/html;q=0.5, text/markdown;q=0.6")).toBe("markdown");
    expect(acceptPreference("text/markdown;q=0")).toBe("html");
    expect(acceptPreference("text/markdown;q=0.0, text/html")).toBe("html");
    expect(acceptPreference("text/html, text/markdown;q=0.5")).toBe("html");
    expect(acceptPreference("text/html, text/markdown")).toBe("html");
    expect(acceptPreference("text/markdown;q=0.5, */*")).toBe("html");
  });

  const page = { body: html("Page", "<p>Body text</p>"), cacheControl: "s-maxage=31536000" };

  it("serves markdown for text/markdown and text/markdown, text/html;q=0.9", async () => {
    for (const accept of ["text/markdown", "text/markdown, text/html;q=0.9"]) {
      fakeSite({ "/p": page });
      const res = await GET(req("/p", { accept }), ctx(["p"]));
      expect(res.headers.get("content-type"), accept).toBe("text/markdown; charset=utf-8");
    }
  });

  it("proxies the HTML back unchanged when markdown is not preferred", async () => {
    for (const accept of ["text/markdown;q=0", "text/html, text/markdown;q=0.5"]) {
      fakeSite({ "/p": page });
      const res = await GET(req("/p", { accept }), ctx(["p"]));
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type"), accept).toBe("text/html; charset=utf-8");
      expect(res.headers.get("vary")).toBe("Accept");
      expect(res.headers.get("cache-control")).toBe("s-maxage=31536000");
      expect(await res.text()).toBe(page.body);
    }
  });

  it("proxies the upstream status too (e.g. 404 HTML)", async () => {
    fakeSite({});
    const res = await GET(req("/nope", { accept: "text/html, text/markdown;q=0.1" }), ctx(["nope"]));
    expect(res.status).toBe(404);
    expect(res.headers.get("content-type")).toBe("text/html");
  });

  it("an explicit .md request (flag) always gets markdown, whatever Accept says", async () => {
    fakeSite({ "/p": page });
    const res = await GET(req("/p?agent-ready-md=1", { accept: "text/html, text/markdown;q=0.1" }), ctx(["p"]));
    expect(res.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
  });

  it("a browser Accept without text/markdown (e.g. /page.md opened in a browser) gets markdown", async () => {
    fakeSite({ "/p": page });
    const res = await GET(req("/p", { accept: "text/html,application/xhtml+xml,*/*;q=0.8" }), ctx(["p"]));
    expect(res.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
  });
});
