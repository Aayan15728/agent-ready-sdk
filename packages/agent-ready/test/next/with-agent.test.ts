import { afterEach, describe, expect, it } from "vitest";
import type { NextConfig } from "next";
import { withAgent } from "../../src/next/index.js";
import { mergeRewrites } from "../../src/next/with-agent.js";
import { CONFIG_ENV, INTERNAL_HEADER } from "../../src/next/types.js";
import { applyBeforeFiles, applyHeaders, loadRoutes } from "./next-router.js";

const SITE = "https://example.com";
const MD = { accept: "text/markdown" };

afterEach(() => {
  delete process.env[CONFIG_ENV];
  delete process.env.AGENT_READY_BASE_PATH;
});

async function rewritesOf(config: NextConfig) {
  return (await config.rewrites!()) as { beforeFiles: any[]; afterFiles: any[]; fallback: any[] };
}

describe("withAgent: options and env", () => {
  it("strips the trailing slash, merges default excludes, defaults linkHeader to true", () => {
    const cfg = withAgent({}, { siteUrl: "https://example.com/", exclude: ["/dashboard/**"] });
    const env = JSON.parse(cfg.env![CONFIG_ENV]!);
    expect(env).toMatchObject({
      siteUrl: "https://example.com",
      exclude: ["/api/**", "/agent-ready/**", "/_next/**", "/dashboard/**"],
      serveMarkdownToBots: [],
      linkHeader: true,
      markdown: { negotiation: true, suffix: true, dir: null },
      discovery: true,
      apiCatalog: true,
      llmsTxt: true,
      llms: { title: "example.com", description: null, routes: null, fullLimit: 50 },
      mcp: "/mcp",
      robots: { aiBots: "allow", disallow: [] },
      contentSignals: { search: true, aiInput: true },
    });
    expect(process.env[CONFIG_ENV]).toBe(cfg.env![CONFIG_ENV]);
  });

  it("keeps the user's env, other config keys, and does not duplicate default excludes", () => {
    const cfg = withAgent(
      { env: { FOO: "bar" }, reactStrictMode: true },
      { siteUrl: SITE, exclude: ["/api/**", "admin"], linkHeader: false },
    );
    expect(cfg.env!.FOO).toBe("bar");
    expect(cfg.reactStrictMode).toBe(true);
    const env = JSON.parse(cfg.env![CONFIG_ENV]!);
    expect(env.exclude).toEqual(["/api/**", "/agent-ready/**", "/_next/**", "/admin"]);
    expect(env.linkHeader).toBe(false);
  });

  it("rejects a missing or relative siteUrl", () => {
    expect(() => withAgent({}, { siteUrl: "" })).toThrow(/siteUrl/);
    expect(() => withAgent({}, { siteUrl: "/relative" })).toThrow(/siteUrl/);
  });
});

describe("withAgent: rewrite merging", () => {
  it("no user rewrites -> object with our rules in beforeFiles", async () => {
    const r = await rewritesOf(withAgent({}, { siteUrl: SITE }));
    expect(r.beforeFiles.length).toBeGreaterThan(0);
    expect(r.afterFiles).toEqual([]);
    expect(r.fallback).toEqual([]);
    for (const rule of r.beforeFiles) {
      expect(rule.missing).toContainEqual({ type: "header", key: INTERNAL_HEADER });
    }
  });

  it("array rewrites are kept as afterFiles", async () => {
    const user = [{ source: "/old", destination: "/new" }];
    const r = await rewritesOf(withAgent({ rewrites: async () => user }, { siteUrl: SITE }));
    expect(r.afterFiles).toEqual(user);
    expect(r.beforeFiles.some((x) => x.destination.startsWith("/agent-ready"))).toBe(true);
  });

  it("object rewrites keep all three groups; ours come first in beforeFiles", async () => {
    const user = {
      beforeFiles: [{ source: "/a", destination: "/b" }],
      afterFiles: [{ source: "/c", destination: "/d" }],
      fallback: [{ source: "/:path*", destination: "https://old.example.com/:path*" }],
    };
    const r = await rewritesOf(withAgent({ rewrites: () => user as any }, { siteUrl: SITE }));
    expect(r.beforeFiles.at(-1)).toEqual(user.beforeFiles[0]);
    expect(r.beforeFiles[0].destination).toMatch(/^\/agent-ready/);
    expect(r.afterFiles).toEqual(user.afterFiles);
    expect(r.fallback).toEqual(user.fallback);
  });

  it("partial object rewrites", async () => {
    const r = await rewritesOf(withAgent({ rewrites: async () => ({ fallback: [{ source: "/x", destination: "/y" }] }) as any }, { siteUrl: SITE }));
    expect(r.afterFiles).toEqual([]);
    expect(r.fallback).toEqual([{ source: "/x", destination: "/y" }]);
  });

  it("mergeRewrites handles undefined, array and object", () => {
    const ours = [{ source: "/x.md", destination: "/agent-ready/x" }];
    expect(mergeRewrites(undefined, ours)).toEqual({ beforeFiles: ours, afterFiles: [], fallback: [] });
    expect(mergeRewrites([{ source: "/a", destination: "/b" }], ours).afterFiles).toHaveLength(1);
    expect(mergeRewrites({ beforeFiles: [{ source: "/a", destination: "/b" }] }, ours).beforeFiles).toHaveLength(2);
  });
});

describe("withAgent: function config", () => {
  it("wraps (phase, ctx) => config, sync and async", async () => {
    const seen: string[] = [];
    const fn = (phase: string) => {
      seen.push(phase);
      return { basePath: "", rewrites: async () => [{ source: "/a", destination: "/b" }] } as NextConfig;
    };
    const wrapped = withAgent(fn, { siteUrl: SITE });
    expect(typeof wrapped).toBe("function");
    const cfg = await wrapped("phase-production-build", { defaultConfig: {} });
    expect(seen).toEqual(["phase-production-build"]);
    expect(cfg.env![CONFIG_ENV]).toBeTruthy();
    const r = await rewritesOf(cfg);
    expect(r.afterFiles).toEqual([{ source: "/a", destination: "/b" }]);

    const asyncWrapped = withAgent(async () => ({ trailingSlash: true }), { siteUrl: SITE });
    const cfg2 = await asyncWrapped("phase-development-server", { defaultConfig: {} });
    expect(cfg2.trailingSlash).toBe(true);
    expect(typeof cfg2.rewrites).toBe("function");
  });
});

describe("rewrites as evaluated by Next's own router", () => {
  it("passes Next's route validation (load-custom-routes)", async () => {
    const cfg = withAgent(
      { rewrites: async () => [{ source: "/old/:slug", destination: "/new/:slug" }] },
      { siteUrl: SITE, exclude: ["/dashboard/**", "/blog/*/drafts", "/files/*.pdf", "/weird(1)+.x/**"], serveMarkdownToBots: ["GPTBot", "Claude.Bot (x)"] },
    );
    const routes = await loadRoutes(cfg as any);
    expect(routes.rewrites.beforeFiles.length).toBeGreaterThanOrEqual(6);
    expect(routes.headers.length).toBe(2);
  });

  it("the validation helper really rejects invalid sources (sanity check)", async () => {
    await expect(
      loadRoutes({ rewrites: async () => [{ source: "/:path((capturing).+)\\.md", destination: "/x/:path" }] }),
    ).rejects.toThrow(/next rejected the routes/);
  });

  it(".md suffix -> /agent-ready/.md/<path> (explicit marker); /index.md -> home", async () => {
    const routes = await loadRoutes(withAgent({}, { siteUrl: SITE }) as any);
    expect(applyBeforeFiles(routes, "/blog/hello.md")).toMatchObject({ pathname: "/agent-ready/.md/blog/hello" });
    expect(applyBeforeFiles(routes, "/pricing.md").pathname).toBe("/agent-ready/.md/pricing");
    expect(applyBeforeFiles(routes, "/index.md")).toMatchObject({ pathname: "/agent-ready/.md" });
    expect(applyBeforeFiles(routes, "/v1.2/notes.md").pathname).toBe("/agent-ready/.md/v1.2/notes");
    // markdown Accept on a .md URL must not double-rewrite
    expect(applyBeforeFiles(routes, "/blog/hello.md", MD).pathname).toBe("/agent-ready/.md/blog/hello");
    expect(applyBeforeFiles(routes, "/blog/hello").rewritten).toBe(false);
  });

  it("Accept: text/markdown rewrites pages and home, but not files", async () => {
    const routes = await loadRoutes(withAgent({}, { siteUrl: SITE }) as any);
    expect(applyBeforeFiles(routes, "/", MD).pathname).toBe("/agent-ready");
    expect(applyBeforeFiles(routes, "/blog/hello", MD).pathname).toBe("/agent-ready/blog/hello");
    expect(applyBeforeFiles(routes, "/blog/hello", { accept: "text/html, text/markdown;q=0.5" }).pathname).toBe(
      "/agent-ready/blog/hello",
    );
    expect(applyBeforeFiles(routes, "/blog/hello", { accept: "text/html,*/*" }).rewritten).toBe(false);
    expect(applyBeforeFiles(routes, "/blog/hello").rewritten).toBe(false);
    expect(applyBeforeFiles(routes, "/sitemap.xml").pathname).toBe("/agent-ready/.resource/sitemap-xml");
    for (const file of ["/favicon.ico", "/img/logo.png"]) {
      expect(applyBeforeFiles(routes, file, MD).rewritten).toBe(false);
    }
    // Generated files go to their resource, never to page conversion.
    expect(applyBeforeFiles(routes, "/llms.txt", MD).pathname).toBe("/agent-ready/.resource/llms");
    expect(applyBeforeFiles(routes, "/robots.txt", MD).pathname).toBe("/agent-ready/.resource/robots");
  });

  it("never rewrites built-in excluded paths (/api, /_next, /agent-ready) or user excludes", async () => {
    const routes = await loadRoutes(
      withAgent({}, { siteUrl: SITE, exclude: ["/dashboard/**", "/blog/*/drafts", "/files/*.pdf"] }) as any,
    );
    const excluded = [
      "/api",
      "/api/users",
      "/_next/static/chunks/app.js",
      "/agent-ready",
      "/agent-ready/blog",
      "/dashboard",
      "/dashboard/settings/team",
      "/blog/post/drafts",
      "/DASHBOARD",
    ];
    for (const p of excluded) {
      expect(applyBeforeFiles(routes, p, MD).rewritten, `${p} (accept)`).toBe(false);
      expect(applyBeforeFiles(routes, `${p}.md`).rewritten, `${p}.md`).toBe(false);
    }
    // near misses are still rewritten
    expect(applyBeforeFiles(routes, "/apis", MD).pathname).toBe("/agent-ready/apis");
    expect(applyBeforeFiles(routes, "/dashboards.md").pathname).toBe("/agent-ready/.md/dashboards");
    expect(applyBeforeFiles(routes, "/blog/post/drafts/x", MD).pathname).toBe("/agent-ready/blog/post/drafts/x");
  });

  it("internal fetches (x-agent-ready-internal) are never rewritten: no loops", async () => {
    const routes = await loadRoutes(withAgent({}, { siteUrl: SITE, serveMarkdownToBots: ["GPTBot"] }) as any);
    const internal = { [INTERNAL_HEADER]: "1", accept: "text/markdown", "user-agent": "GPTBot/1.0" };
    expect(applyBeforeFiles(routes, "/blog/hello", internal).rewritten).toBe(false);
    expect(applyBeforeFiles(routes, "/blog/hello.md", internal).rewritten).toBe(false);
    expect(applyBeforeFiles(routes, "/", internal).rewritten).toBe(false);
  });

  it("opt-in bots get markdown (substring, regex chars escaped); others and RSC requests do not", async () => {
    const routes = await loadRoutes(withAgent({}, { siteUrl: SITE, serveMarkdownToBots: ["GPTBot", "Bot.v2 (x)"] }) as any);
    const ua = (s: string) => ({ "user-agent": s });
    expect(applyBeforeFiles(routes, "/docs", ua("Mozilla/5.0 (compatible; GPTBot/1.2)")).pathname).toBe("/agent-ready/docs");
    expect(applyBeforeFiles(routes, "/", ua("GPTBot")).pathname).toBe("/agent-ready");
    expect(applyBeforeFiles(routes, "/docs", ua("x Bot.v2 (x) y")).pathname).toBe("/agent-ready/docs");
    expect(applyBeforeFiles(routes, "/docs", ua("BotXv2 (x)")).rewritten).toBe(false);
    expect(applyBeforeFiles(routes, "/docs", ua("Mozilla/5.0 Chrome")).rewritten).toBe(false);
    expect(applyBeforeFiles(routes, "/docs", { "user-agent": "GPTBot", rsc: "1" }).rewritten).toBe(false);
    expect(applyBeforeFiles(routes, "/robots.txt", ua("GPTBot")).pathname).toBe("/agent-ready/.resource/robots");
    const none = await loadRoutes(withAgent({}, { siteUrl: SITE }) as any);
    expect(applyBeforeFiles(none, "/docs", ua("GPTBot")).rewritten).toBe(false);
  });

  it("user beforeFiles still apply after ours", async () => {
    const routes = await loadRoutes(
      withAgent({ rewrites: async () => ({ beforeFiles: [{ source: "/legacy", destination: "/modern" }] }) }, { siteUrl: SITE }) as any,
    );
    expect(applyBeforeFiles(routes, "/legacy").pathname).toBe("/modern");
  });

  it("works with basePath (Next prefixes sources and destinations)", async () => {
    const routes = await loadRoutes(withAgent({ basePath: "/docs" }, { siteUrl: SITE }) as any);
    expect(applyBeforeFiles(routes, "/docs/intro.md").pathname).toBe("/docs/agent-ready/.md/intro");
    expect(applyBeforeFiles(routes, "/docs/intro", MD).pathname).toBe("/docs/agent-ready/intro");
    expect(applyHeaders(routes, "/docs/intro").Link).toBe('</docs/intro.md>; rel="alternate"; type="text/markdown", </docs/llms.txt>; rel="describedby"; type="text/plain", </docs/.well-known/api-catalog>; rel="api-catalog"');
    expect(applyBeforeFiles(routes, "/docs/llms.txt").pathname).toBe("/docs/agent-ready/.resource/llms");
    expect(applyBeforeFiles(routes, "/docs/mcp").pathname).toBe("/docs/agent-ready/.mcp");
    expect(applyBeforeFiles(routes, "/docs/intro", { accept: "Text/Markdown" }).pathname).toBe("/docs/agent-ready/intro");
  });
});

describe("Link headers", () => {
  const LINK = (href: string) =>
    `<${href}>; rel="alternate"; type="text/markdown", </llms.txt>; rel="describedby"; type="text/plain", </.well-known/api-catalog>; rel="api-catalog"`;

  it("adds rel=alternate for HTML pages only", async () => {
    const routes = await loadRoutes(withAgent({}, { siteUrl: SITE, exclude: ["/dashboard/**"] }) as any);
    expect(applyHeaders(routes, "/").Link).toBe(LINK("/index.md"));
    expect(applyHeaders(routes, "/blog/hello").Link).toBe(LINK("/blog/hello.md"));
    expect(applyHeaders(routes, "/blog/hello/").Link).toBe(LINK("/blog/hello.md"));
    for (const p of ["/_next/static/x.js", "/api/x", "/favicon.ico", "/robots.txt", "/blog/hello.md", "/dashboard/x", "/agent-ready/x"]) {
      expect(applyHeaders(routes, p).Link, p).toBeUndefined();
    }
  });

  it("is disabled with linkHeader: false", async () => {
    const cfg = withAgent({}, { siteUrl: SITE, linkHeader: false, contentSignals: false });
    expect(cfg.headers).toBeUndefined();
  });

  it("preserves user headers, which win for the same key", async () => {
    const cfg = withAgent(
      {
        headers: async () => [
          { source: "/:path*", headers: [{ key: "X-Frame-Options", value: "DENY" }] },
          { source: "/special", headers: [{ key: "Link", value: "<https://cdn.example.com>; rel=preconnect" }] },
        ],
      },
      { siteUrl: SITE },
    );
    const routes = await loadRoutes(cfg as any);
    expect(applyHeaders(routes, "/blog")).toEqual({ "X-Frame-Options": "DENY", Link: LINK("/blog.md"), "Content-Signal": "search=yes, ai-input=yes" });
    expect(applyHeaders(routes, "/special").Link).toBe("<https://cdn.example.com>; rel=preconnect");

    const off = withAgent({ headers: async () => [{ source: "/a", headers: [{ key: "X", value: "1" }] }] }, { siteUrl: SITE, linkHeader: false, contentSignals: false });
    expect(await off.headers!()).toEqual([{ source: "/a", headers: [{ key: "X", value: "1" }] }]);
  });
});
