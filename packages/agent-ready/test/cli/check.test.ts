import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { markdownSuffixUrl, renderReport, runChecks } from "../../src/cli/check.js";
import { main } from "../../src/cli/main.js";
import { loadPlaywright } from "../../src/cli/playwright.js";
import type { CheckResult } from "../../src/cli/score.js";
import { createTestIo } from "./helpers.js";

const noPlaywright = async () => null;

const ARTICLE = `<h1>Good site</h1><p>${"Agents can read this server-rendered paragraph. ".repeat(20)}</p>`;

function goodSite(): Server {
  return createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    const accept = req.headers.accept ?? "";
    const origin = `http://${req.headers.host}`;
    if (url.pathname === "/robots.txt") {
      res.writeHead(200, { "content-type": "text/plain" });
      return res.end("User-agent: *\nDisallow: /admin\nContent-Signal: search=yes, ai-input=yes, ai-train=no\n\nUser-agent: GPTBot\nAllow: /\n");
    }
    if (url.pathname === "/sitemap.xml") {
      res.writeHead(200, { "content-type": "application/xml" });
      return res.end(`<?xml version="1.0"?><urlset><url><loc>${origin}/</loc></url></urlset>`);
    }
    if (url.pathname === "/.well-known/agent-skills/index.json") {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ skills: [{ name: "read-good-site", type: "skill-md", url: "/s/SKILL.md" }] }));
    }
    if (url.pathname === "/llms.txt") {
      res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
      return res.end(`# Good site\n\n> A test site.\n\n## Pages\n\n- [Home](${origin}/index.md): the home page\n`);
    }
    const markdown = `---\ntitle: Good site\n---\n\n# Good site\n\nAgents can read this.\n`;
    if (url.pathname === "/index.md") {
      res.writeHead(200, { "content-type": "text/markdown; charset=utf-8" });
      return res.end(markdown);
    }
    if (url.pathname === "/") {
      if (accept.includes("text/markdown")) {
        res.writeHead(200, {
          "content-type": "text/markdown; charset=utf-8",
          vary: "Accept",
          link: `<${origin}/>; rel="canonical"`,
          "x-markdown-tokens": "12",
        });
        return res.end(markdown);
      }
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        link: '</index.md>; rel="alternate"; type="text/markdown"',
      });
      return res.end(`<!doctype html><html><head><title>Good</title>
<script type="application/ld+json">{"@context":"https://schema.org","@type":"WebSite","name":"Good"}</script>
</head><body><main>${ARTICLE}</main></body></html>`);
    }
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("not found");
  });
}

function badSite(): Server {
  return createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    if (url.pathname === "/robots.txt") {
      res.writeHead(200, { "content-type": "text/plain" });
      return res.end("User-agent: GPTBot\nDisallow: /\n\nUser-agent: *\nAllow: /\n");
    }
    // Every route is a JS-only SPA shell (catch-all), including /llms.txt and /index.md.
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><html><head><title>Bad</title></head><body><div id="root"></div>
<script>document.getElementById("root").innerText = ${JSON.stringify("Rendered only in the browser. ".repeat(30))};</script>
</body></html>`);
  });
}

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

let good: Server;
let bad: Server;
let goodUrl: string;
let badUrl: string;
let hasBrowser = false;

beforeAll(async () => {
  good = goodSite();
  bad = badSite();
  goodUrl = await listen(good);
  badUrl = await listen(bad);
  const pw = await loadPlaywright();
  if (pw) {
    try {
      const b = await pw.chromium.launch({ headless: true });
      await b.close();
      hasBrowser = true;
    } catch {
      hasBrowser = false;
    }
  }
});

afterAll(async () => {
  await new Promise((r) => good.close(r));
  await new Promise((r) => bad.close(r));
});

const byId = (checks: CheckResult[], id: string): CheckResult => {
  const found = checks.find((c) => c.id === id);
  if (!found) throw new Error(`missing check ${id}`);
  return found;
};

describe("markdownSuffixUrl", () => {
  it("maps page URLs to .md URLs", () => {
    expect(markdownSuffixUrl("https://a.com/")).toBe("https://a.com/index.md");
    expect(markdownSuffixUrl("https://a.com")).toBe("https://a.com/index.md");
    expect(markdownSuffixUrl("https://a.com/blog/")).toBe("https://a.com/blog.md");
    expect(markdownSuffixUrl("https://a.com/blog/post?x=1#h")).toBe("https://a.com/blog/post.md?x=1");
    expect(markdownSuffixUrl("https://a.com/a.md")).toBe("https://a.com/a.md");
  });
});

describe("check against a good site", () => {
  it("passes every check (Playwright skipped)", async () => {
    const report = await runChecks(goodUrl, { loadPlaywright: noPlaywright, timeout: 5000 });
    for (const c of report.checks.filter((c) => c.id !== "ssr-ratio")) expect([c.id, c.status]).toEqual([c.id, "pass"]);
    expect(byId(report.checks, "ssr-ratio").status).toBe("skip");
    expect(byId(report.checks, "json-ld").detail).toContain("WebSite");
    expect(byId(report.checks, "markdown-link").detail).toContain("Link header");
    expect(report.score).toBe(100);
    expect(report.possible).toBe(92);
  });

  it("measures the server-rendered ratio with Playwright when available", async (ctx) => {
    if (!hasBrowser) ctx.skip();
    const report = await runChecks(goodUrl, { timeout: 15000 });
    const ssr = byId(report.checks, "ssr-ratio");
    expect(ssr.status).toBe("pass");
    expect(ssr.data?.ratio as number).toBeGreaterThan(0.9);
    expect(report.score).toBe(100);
  }, 60000);

  it("CLI prints a table and exits 0", async () => {
    const io = createTestIo();
    const code = await main(["check", goodUrl, "--min", "90"], { io, loadPlaywright: noPlaywright });
    expect(code).toBe(0);
    const out = io.text();
    expect(out).toMatch(/✓ Markdown via Accept header\s+20\/20\s+served as text\/markdown/);
    expect(out).toMatch(/– Server-rendered content\s+–\/8\s+skipped: Playwright not installed/);
    expect(out).toContain("Score 100/100");
    expect(out).not.toContain("Lost points");
  });
});

describe("check against a bad site", () => {
  it("fails markdown, llms.txt, JSON-LD and reports GPTBot blocked", async () => {
    const report = await runChecks(badUrl, { loadPlaywright: noPlaywright, timeout: 5000 });
    expect(byId(report.checks, "markdown-accept").status).toBe("fail");
    expect(byId(report.checks, "markdown-suffix").detail).toContain("not markdown");
    expect(byId(report.checks, "llms-txt").detail).toContain("HTML page");
    expect(byId(report.checks, "json-ld").status).toBe("fail");
    expect(byId(report.checks, "markdown-link").status).toBe("fail");
    const robots = byId(report.checks, "robots");
    expect(robots.status).toBe("warn");
    expect(robots.data?.blocked).toEqual(["GPTBot"]);
    expect(robots.points).toBe(9);
    expect(byId(report.checks, "not-found").detail).toContain("soft 404");
    expect(byId(report.checks, "sitemap").status).toBe("fail");
    expect(byId(report.checks, "agent-skills").status).toBe("fail");
    expect(byId(report.checks, "content-signal").status).toBe("fail");
    expect(byId(report.checks, "markdown-headers").status).toBe("fail");
    // 9 of 92 points
    expect(report.score).toBe(10);
  });

  it("warns about JS-only content with Playwright when available", async (ctx) => {
    if (!hasBrowser) ctx.skip();
    const report = await runChecks(badUrl, { timeout: 15000 });
    const ssr = byId(report.checks, "ssr-ratio");
    expect(ssr.status).toBe("warn");
    expect(ssr.points).toBe(0);
    expect(ssr.data?.ratio).toBe(0);
    expect(report.possible).toBe(100);
    expect(report.score).toBe(9);
  }, 60000);

  it("--min exits 1, and lists one reason per lost point", async () => {
    const io = createTestIo();
    expect(await main(["check", badUrl, "--min", "50"], { io, loadPlaywright: noPlaywright })).toBe(1);
    const out = io.text();
    expect(out).toContain("below --min 50");
    expect(out).toMatch(/✗ robots\.txt allows AI bots\s+9\/10\s+blocks GPTBot/);
    expect(out).toContain("Lost points:");
    expect(out).toContain("-20  Markdown via Accept header:");
    expect(out).toContain("-1  robots.txt allows AI bots: Allow GPTBot");
    // Exit 0 without --min.
    expect(await main(["check", badUrl], { io: createTestIo(), loadPlaywright: noPlaywright })).toBe(0);
  });

  it("--json prints a machine-readable result", async () => {
    const io = createTestIo();
    expect(await main(["check", badUrl, "--json", "--min", "10"], { io, loadPlaywright: noPlaywright })).toBe(0);
    const json = JSON.parse(io.stdout) as {
      score: number;
      passed: boolean;
      min: number;
      checks: { id: string; status: string; points: number; weight: number; detail: string }[];
    };
    expect(json.score).toBe(10);
    expect(json.passed).toBe(true);
    expect(json.min).toBe(10);
    expect(json.checks.map((c) => c.id)).toEqual([
      "markdown-accept",
      "markdown-suffix",
      "llms-txt",
      "robots",
      "json-ld",
      "markdown-link",
      "ssr-ratio",
      "markdown-headers",
      "content-signal",
      "sitemap",
      "not-found",
      "agent-skills",
    ]);
  });
});

describe("check errors", () => {
  it("exits 2 when the main URL is unreachable", async () => {
    const server = createServer();
    const url = await listen(server);
    await new Promise((r) => server.close(r));
    const io = createTestIo();
    expect(await main(["check", url], { io, loadPlaywright: noPlaywright })).toBe(2);
    expect(io.stderr).toContain("could not fetch");

    const jsonIo = createTestIo();
    expect(await main(["check", url, "--json"], { io: jsonIo, loadPlaywright: noPlaywright })).toBe(2);
    expect(JSON.parse(jsonIo.stdout).score).toBeNull();
  });

  it("exits 2 when the main URL returns an HTTP error", async () => {
    const io = createTestIo();
    expect(await main(["check", `${goodUrl}/missing`], { io, loadPlaywright: noPlaywright })).toBe(2);
    expect(io.stderr).toContain("HTTP 404");
  });

  it("exits 2 on bad usage", async () => {
    expect(await main(["check"], { io: createTestIo() })).toBe(2);
    expect(await main(["check", goodUrl, "--min", "abc"], { io: createTestIo() })).toBe(2);
    expect(await main(["check", goodUrl, "--timeout", "0"], { io: createTestIo() })).toBe(2);
    expect(await main(["check", goodUrl, "--nope"], { io: createTestIo() })).toBe(2);
    expect(await main(["frobnicate"], { io: createTestIo() })).toBe(2);
  });

  it("renderReport works without color", async () => {
    const report = await runChecks(goodUrl, { loadPlaywright: noPlaywright });
    expect(renderReport(report)).not.toContain("\u001b[");
  });
});
