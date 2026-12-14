import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { agentReady, routeRequest } from "../../src/node/index.js";
import { resolveOptions } from "../../src/next/config.js";
import { CONFIG_ENV } from "../../src/next/types.js";

const HTML = (title: string, text: string) =>
  `<!doctype html><html><head><title>${title}</title><meta name="description" content="${title} page"></head><body><nav>menu</nav><main><h1>${title}</h1><p>${text.repeat(15)}</p></main></body></html>`;

let server: Server;
let ownSitemap = true;
let base: string;
const prev = process.env[CONFIG_ENV];

beforeAll(async () => {
  let mw: ReturnType<typeof agentReady>;
  server = createServer((req, res) => {
    void mw(req, res, () => {
      const path = new URL(req.url ?? "/", "http://x").pathname;
      if (path === "/sitemap.xml" && ownSitemap) {
        res.setHeader("content-type", "application/xml");
        return res.end(`<urlset><url><loc>${base}/</loc></url><url><loc>${base}/pricing</loc></url></urlset>`);
      }
      const pages: Record<string, string> = { "/": HTML("Home", "Welcome home. "), "/pricing": HTML("Pricing", "Team is $8 per member. "), "/admin": HTML("Admin", "secret ") };
      if (!pages[path]) {
        res.statusCode = 404;
        return res.end("not found");
      }
      res.setHeader("content-type", "text/html; charset=utf-8");
      res.end(pages[path]);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  mw = agentReady({ siteUrl: base, siteName: "Shop", exclude: ["/admin"], cacheTtl: 0 });
});

afterAll(async () => {
  await new Promise((r) => server.close(r));
  if (prev === undefined) delete process.env[CONFIG_ENV];
  else process.env[CONFIG_ENV] = prev;
});

describe("@aayan91/agent-ready/node", () => {
  it("serves markdown by Accept and by .md, and HTML otherwise with discovery headers", async () => {
    const md = await fetch(`${base}/pricing`, { headers: { accept: "text/markdown" } });
    expect(md.headers.get("content-type")).toContain("text/markdown");
    const body = await md.text();
    expect(body).toContain("# Pricing");
    expect(body).not.toContain("menu");
    expect(await (await fetch(`${base}/pricing.md`)).text()).toBe(body);
    expect(await (await fetch(`${base}/index.md`)).text()).toContain("# Home");

    const html = await fetch(`${base}/pricing`);
    expect(html.headers.get("content-type")).toContain("text/html");
    expect(html.headers.get("link")).toContain('</pricing.md>; rel="alternate"; type="text/markdown"');
    expect(html.headers.get("content-signal")).toBe("search=yes, ai-input=yes");
  });

  it("never converts excluded pages", async () => {
    const res = await fetch(`${base}/admin`, { headers: { accept: "text/markdown" } });
    expect(res.headers.get("content-type")).toContain("text/html");
    expect(res.headers.get("link")).toBeNull();
    expect((await fetch(`${base}/admin.md`)).status).toBe(404);
  });

  it("generates llms.txt, robots.txt, discovery files and the MCP server", async () => {
    const llms = await (await fetch(`${base}/llms.txt`)).text();
    expect(llms).toMatch(/^# Shop\n\n> Home page/);
    expect(llms).toContain(`${base}/pricing.md`);
    expect(await (await fetch(`${base}/robots.txt`)).text()).toContain("User-agent: GPTBot");
    expect((await (await fetch(`${base}/.well-known/mcp/server-card.json`)).json()).transport.url).toBe(`${base}/mcp`);
    expect((await fetch(`${base}/.well-known/agent-skills/index.json`)).status).toBe(200);
    const rpc = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "read_page", arguments: { path: "/pricing" } } }),
    });
    expect(((await rpc.json()) as any).result.content[0].text).toContain("$8 per member");
  });

  it("HEAD gets headers only; unknown files fall through", async () => {
    const head = await fetch(`${base}/pricing.md`, { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");
    expect((await fetch(`${base}/nope.txt`)).status).toBe(404);
  });
});

describe("@aayan91/agent-ready/node without a sitemap", () => {
  it("finds pages by crawling links and serves a generated sitemap.xml", async () => {
    // Pages link to each other; the app has no sitemap.xml of its own.
    ownSitemap = false;
    const { agentReady: make } = await import("../../src/node/index.js");
    const pages: Record<string, string> = {
      "/": `<html><head><title>Home</title></head><body><main><h1>Home</h1><p>${"Hi. ".repeat(40)}</p><a href="/docs/start">Docs</a> <a href="pricing">Pricing</a> <a href="/logo.png">x</a> <a href="https://elsewhere.example/">out</a></main></body></html>`,
      "/docs/start": `<html><head><title>Start</title><meta name="description" content="How to start"></head><body><main><h1>Start</h1><p>${"Begin. ".repeat(40)}</p><a href="/docs/next">Next</a></main></body></html>`,
      "/docs/next": `<html><head><title>Next</title></head><body><main><h1>Next</h1><p>${"More. ".repeat(40)}</p></main></body></html>`,
      "/pricing": `<html><head><title>Pricing</title></head><body><main><h1>Pricing</h1><p>${"Cheap. ".repeat(40)}</p></main></body></html>`,
    };
    let mw2: ReturnType<typeof make>;
    const srv = createServer((req, res) => {
      void mw2(req, res, () => {
        const path = new URL(req.url ?? "/", "http://x").pathname;
        if (!pages[path]) return res.writeHead(404).end();
        res.setHeader("content-type", "text/html");
        res.end(pages[path]);
      });
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const b = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
    mw2 = make({ siteUrl: b, siteName: "Docs site", cacheTtl: 0 });
    try {
      const xml = await (await fetch(`${b}/sitemap.xml`)).text();
      for (const p of ["/", "/docs/start", "/docs/next", "/pricing"]) expect(xml).toContain(`<loc>${b}${p === "/" ? "/" : p}</loc>`);
      expect(xml).not.toContain("logo.png");
      expect(xml).not.toContain("elsewhere");
      const md = await (await fetch(`${b}/sitemap.md`)).text();
      expect(md).toContain("## Docs");
      expect(md).toContain(`- [Start](${b}/docs/start.md): How to start`);
      const robots = await (await fetch(`${b}/robots.txt`)).text();
      expect(robots).toContain(`Sitemap: ${b}/sitemap.xml`);
      expect(robots).toContain(`${b}/sitemap.md`);
      expect(await (await fetch(`${b}/llms.txt`)).text()).toContain(`${b}/docs/next.md`);
    } finally {
      await new Promise((r) => srv.close(r));
      ownSitemap = true;
    }
  });

  it("steps aside when the app serves its own sitemap.xml", async () => {
    const res = await fetch(`${base}/sitemap.xml`);
    expect(await res.text()).toContain("<urlset><url>");
  });
});

describe("routeRequest", () => {
  const cfg = resolveOptions({ siteUrl: "https://a.com", exclude: ["/dashboard/**"] });
  it("maps public URLs like the Next.js rewrites", () => {
    expect(routeRequest("GET", "/llms.txt", {}, cfg)).toEqual([".resource", "llms"]);
    expect(routeRequest("POST", "/mcp", {}, cfg)).toEqual([".mcp"]);
    expect(routeRequest("GET", "/docs/a.md", {}, cfg)).toEqual([".md", "docs", "a"]);
    expect(routeRequest("GET", "/docs/a/", { accept: "text/markdown" }, cfg)).toEqual(["docs", "a"]);
    expect(routeRequest("GET", "/", { accept: "text/markdown" }, cfg)).toEqual([]);
    expect(routeRequest("GET", "/docs/a", { accept: "text/html" }, cfg)).toBeNull();
    expect(routeRequest("GET", "/dashboard/x", { accept: "text/markdown" }, cfg)).toBeNull();
    expect(routeRequest("GET", "/dashboard.md", {}, cfg)).toBeNull();
    expect(routeRequest("GET", "/logo.png", { accept: "text/markdown" }, cfg)).toBeNull();
    expect(routeRequest("POST", "/docs/a", { accept: "text/markdown" }, cfg)).toBeNull();
    expect(routeRequest("GET", "/docs/a", { accept: "text/markdown", internal: true }, cfg)).toBeNull();
  });
});
