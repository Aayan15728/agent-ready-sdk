import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resolveOptions } from "../../src/next/config.js";
import { CONFIG_ENV } from "../../src/next/types.js";
import { POST, GET, OPTIONS } from "../../src/next/markdown-route.js";
import { buildServerCard, toPagePath } from "../../src/next/mcp.js";

const PAGES: Record<string, string> = {
  "/": `<html><head><title>Acme</title><meta name="description" content="Notes for teams"></head><body><main><h1>Acme</h1><p>${"Welcome to Acme notes. ".repeat(20)}</p></main></body></html>`,
  "/pricing": `<html><head><title>Pricing</title></head><body><main><h1>Pricing</h1><p>${"The Team plan costs eight dollars per member. ".repeat(10)}</p></main></body></html>`,
  "/dashboard": `<html><body><main><h1>Secret dashboard</h1></main></body></html>`,
};

let server: Server;
let origin: string;
const prev = process.env[CONFIG_ENV];

beforeAll(async () => {
  server = createServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://x").pathname;
    if (path === "/sitemap.xml") {
      res.writeHead(200, { "content-type": "application/xml" });
      return res.end(`<urlset>${Object.keys(PAGES).map((p) => `<url><loc>${origin}${p}</loc></url>`).join("")}</urlset>`);
    }
    const html = PAGES[path];
    if (!html) return res.writeHead(404).end();
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(html);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env[CONFIG_ENV] = JSON.stringify(resolveOptions({ siteUrl: origin, siteName: "Acme", exclude: ["/dashboard/**"], cacheTtl: 0 }, { sitemap: true }));
});

afterAll(async () => {
  await new Promise((r) => server.close(r));
  if (prev === undefined) delete process.env[CONFIG_ENV];
  else process.env[CONFIG_ENV] = prev;
});

const ctx = { params: { path: [".mcp"] } };
async function rpc(body: unknown, headers: Record<string, string> = {}) {
  const res = await POST(new Request(`${origin}/mcp`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers }, body: JSON.stringify(body) }), ctx);
  return { status: res.status, json: res.status === 202 ? null : ((await res.json()) as any), res };
}

describe("MCP server", () => {
  it("initializes, negotiating the protocol version", async () => {
    const { json, res } = await rpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } });
    expect(res.headers.get("content-type")).toBe("application/json");
    expect(json.result.protocolVersion).toBe("2025-06-18");
    expect(json.result.capabilities.tools).toBeDefined();
    expect(json.result.serverInfo.name).toMatch(/-content$/);
    const unknown = await rpc({ jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: "1999-01-01" } });
    expect(unknown.json.result.protocolVersion).toBe("2025-11-25");
  });

  it("answers server/discover without a session", async () => {
    const { json } = await rpc({ jsonrpc: "2.0", id: 9, method: "server/discover", params: {} });
    expect(json.result.supportedVersions).toContain("2025-06-18");
    expect(json.result.capabilities.tools).toBeDefined();
  });

  it("answers notifications with 202 and unknown methods with -32601", async () => {
    expect((await rpc({ jsonrpc: "2.0", method: "notifications/initialized" })).status).toBe(202);
    expect((await rpc({ jsonrpc: "2.0", id: 3, method: "nope" })).json.error.code).toBe(-32601);
    const bad = await POST(new Request(`${origin}/mcp`, { method: "POST", body: "{" }), ctx);
    expect(bad.status).toBe(400);
  });

  it("refuses JSON-RPC batches and direct hits on the internal route", async () => {
    expect((await rpc([{ jsonrpc: "2.0", id: 1, method: "ping" }])).status).toBe(400);
    const direct = await POST(new Request(`${origin}/agent-ready/.mcp`, { method: "POST", body: "{}" }), ctx);
    expect(direct.status).toBe(405);
  });

  it("lists read-only tools", async () => {
    const { json } = await rpc({ jsonrpc: "2.0", id: 4, method: "tools/list" });
    expect(json.result.tools.map((t: any) => t.name)).toEqual(["list_pages", "search_pages", "read_page"]);
    for (const t of json.result.tools) expect(t.annotations.readOnlyHint).toBe(true);
  });

  it("list_pages skips excluded pages", async () => {
    const { json } = await rpc({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "list_pages", arguments: {} } });
    const text = json.result.content[0].text as string;
    expect(text).toContain(`${origin}/pricing`);
    expect(text).not.toContain("dashboard");
  });

  it("read_page returns markdown and refuses excluded or foreign pages", async () => {
    const ok = await rpc({ jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "read_page", arguments: { path: `${origin}/pricing.md` } } });
    expect(ok.json.result.content[0].text).toContain("# Pricing");
    for (const path of ["/dashboard", "https://evil.example/x", "/../etc/passwd", "/missing"]) {
      const r = await rpc({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "read_page", arguments: { path } } });
      expect(r.json.result.isError, path).toBe(true);
    }
  });

  it("search_pages ranks matching pages with a snippet", async () => {
    const { json } = await rpc({ jsonrpc: "2.0", id: 8, method: "tools/call", params: { name: "search_pages", arguments: { query: "team plan dollars" } } });
    const text = json.result.content[0].text as string;
    expect(text).toMatch(/^1 result/);
    expect(text).toContain(`${origin}/pricing`);
    expect(text).toContain("eight dollars");
  });

  it("GET is 405, OPTIONS is a CORS preflight", async () => {
    expect((await GET(new Request(`${origin}/mcp`), ctx)).status).toBe(405);
    const pre = await OPTIONS(new Request(`${origin}/mcp`, { method: "OPTIONS" }), ctx);
    expect(pre.status).toBe(204);
    expect(pre.headers.get("access-control-allow-origin")).toBe("*");
  });

  it("server card names the transport and tools", () => {
    const card = buildServerCard(resolveOptions({ siteUrl: "https://acme.com" }));
    expect(card.transport).toEqual({ type: "streamable-http", url: "https://acme.com/mcp" });
    expect(card.serverInfo.name).toBe("acme.com-content");
    expect(card.tools).toHaveLength(3);
  });

  it("toPagePath normalizes paths and URLs", () => {
    const c = { origin: "http://localhost:3000", basePath: "", config: resolveOptions({ siteUrl: "https://acme.com" }), site: new URL("https://acme.com") };
    expect(toPagePath("pricing", c)).toBe("/pricing");
    expect(toPagePath("/index.md", c)).toBe("/");
    expect(toPagePath("https://acme.com/docs/a.md?x=1", c)).toBe("/docs/a");
    expect(toPagePath("http://localhost:3000/b", c)).toBe("/b");
    expect(toPagePath("https://other.com/b", c)).toBeNull();
    expect(toPagePath("/api/secret", c)).toBeNull();
  });
});

describe("generated llms.txt", () => {
  it("is served from the resource route with the home description and an Agent access section", async () => {
    const res = await GET(new Request(`${origin}/llms.txt`), { params: { path: [".resource", "llms"] } });
    const body = await res.text();
    expect(body).toMatch(/^# Acme\n\n> Notes for teams/);
    expect(body).toContain(`(${origin}/pricing.md)`);
    expect(body).not.toContain("dashboard");
    expect(body).toContain("## Agent access");
    expect(body).toContain(`[MCP server](${origin}/mcp)`);
  });
});
