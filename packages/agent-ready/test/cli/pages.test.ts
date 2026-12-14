import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileForPath, hashMarkdown, pathForFile, readSourceHash, runPages, withSourceHash } from "../../src/cli/pages.js";
import { createTestIo } from "./helpers.js";

describe("frontmatter hash helpers", () => {
  const h = hashMarkdown("# Hi\n");
  it("adds frontmatter when missing", () => {
    const md = withSourceHash("# Hi\n", h);
    expect(md.startsWith(`---\nsource_sha256: "${h}"\n---\n\n# Hi`)).toBe(true);
    expect(readSourceHash(md)).toBe(h);
  });
  it("replaces an existing hash and keeps other keys", () => {
    const once = withSourceHash("---\ntitle: A\n---\n\n# A\n", "0".repeat(64));
    const twice = withSourceHash(once, h);
    expect(twice).toContain("title: A");
    expect(twice.match(/source_sha256/g)).toHaveLength(1);
    expect(readSourceHash(twice)).toBe(h);
  });
  it("returns null without a hash", () => {
    expect(readSourceHash("---\ntitle: A\n---\n# A")).toBeNull();
    expect(readSourceHash("# A")).toBeNull();
  });
});

describe("path mapping", () => {
  it("maps paths to files and back, refusing escapes", () => {
    expect(fileForPath("/r", "/")).toBe(resolve("/r", "index.md"));
    expect(fileForPath("/r", "/docs/intro/")).toBe(resolve("/r", "docs", "intro.md"));
    expect(fileForPath("/r", "/../etc/passwd")).toBeNull();
    expect(fileForPath("/r", "/%2e%2e/x")).toBeNull();
    expect(pathForFile("/r", resolve("/r", "index.md"))).toBe("/");
    expect(pathForFile("/r", resolve("/r", "docs", "intro.md"))).toBe("/docs/intro");
  });
});

describe("agent-ready pages", () => {
  let server: Server;
  let url: string;
  let cwd: string;
  let pricing = "# Pricing\n\nFree.\n";

  beforeAll(async () => {
    server = createServer((req, res) => {
      const path = new URL(req.url ?? "/", "http://x").pathname;
      if (path === "/sitemap.xml") {
        res.writeHead(200, { "content-type": "application/xml" });
        return res.end(`<urlset><url><loc>${url}/</loc></url><url><loc>${url}/pricing</loc></url></urlset>`);
      }
      const ok = req.headers.accept === "text/markdown" && req.headers["x-agent-ready-source"] === "converted";
      if (ok && (path === "/" || path === "/pricing")) {
        res.writeHead(200, { "content-type": "text/markdown; charset=utf-8" });
        return res.end(path === "/" ? "# Home\n" : pricing);
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    cwd = await mkdtemp(join(tmpdir(), "agent-ready-pages-"));
  });

  afterAll(async () => {
    await new Promise((r) => server.close(r));
    await rm(cwd, { recursive: true, force: true });
  });

  it("exports every sitemap page, keeps edits, and detects drift", async () => {
    const io = createTestIo();
    expect(await runPages({ url, cwd, dir: "agent" }, io)).toBe(0);
    expect(io.text()).toContain("2 written");
    const file = join(cwd, "agent", "pricing.md");
    const exported = await readFile(file, "utf8");
    expect(readSourceHash(exported)).toBe(hashMarkdown(pricing));
    expect(await readFile(join(cwd, "agent", "index.md"), "utf8")).toContain("# Home");

    // Hand edits survive a re-export without --force.
    await writeFile(file, exported.replace("Free.", "Free forever."));
    const again = createTestIo();
    await runPages({ url, cwd, dir: "agent" }, again);
    expect(again.text()).toContain("exists, kept");
    expect(await readFile(file, "utf8")).toContain("Free forever.");

    // Up to date.
    const check = createTestIo();
    expect(await runPages({ url, cwd, dir: "agent", check: true }, check)).toBe(0);
    expect(check.text()).toContain("All hand-written pages match");

    // The HTML page changes: --check fails.
    pricing = "# Pricing\n\nFree. Team $8.\n";
    const drift = createTestIo();
    expect(await runPages({ url, cwd, dir: "agent", check: true }, drift)).toBe(1);
    expect(drift.text()).toContain("changed since you exported");
  });

  it("--only exports just the listed pages and reports missing ones", async () => {
    const io = createTestIo();
    const dir = "only";
    expect(await runPages({ url, cwd, dir, only: ["pricing", "/nope"] }, io)).toBe(0);
    expect(io.text()).toContain("1 written, 1 failed");
    await expect(readFile(join(cwd, dir, "index.md"), "utf8")).rejects.toThrow();
  });
});
