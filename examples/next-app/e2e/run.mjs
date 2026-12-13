#!/usr/bin/env node
// End-to-end test for the agent-ready example app. Plain Node (20+), no dependencies.
//
//   node e2e/run.mjs              build the app, start it on :3000, run the assertions
//   node e2e/run.mjs --no-build   reuse the existing .next build
//   node e2e/run.mjs --verbose    stream the Next.js server log
//
// Env: PORT (default 3000), SITE_URL (default http://localhost:$PORT),
//      E2E_REQUIRE_PLAYWRIGHT=1 to fail (instead of skip) when the CLI cannot run its browser check.
//
// Requires the package to be built first (`pnpm build` at the repo root).

import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const args = new Set(process.argv.slice(2));
const BUILD = !args.has("--no-build");
const VERBOSE = args.has("--verbose");
const REQUIRE_PLAYWRIGHT = process.env.E2E_REQUIRE_PLAYWRIGHT === "1";

const PORT = Number(process.env.PORT ?? 3000);
const BASE = `http://localhost:${PORT}`;
const SITE_URL = (process.env.SITE_URL ?? BASE).replace(/\/+$/, "");

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = path.resolve(appDir, "../..");
const pkgDir = path.join(repoRoot, "packages/agent-ready");
const cliPath = path.join(pkgDir, "dist/cli/index.js");
const require = createRequire(import.meta.url);
const nextBin = path.join(path.dirname(require.resolve("next/package.json")), "dist/bin/next");

const env = { ...process.env, SITE_URL, PORT: String(PORT), NEXT_TELEMETRY_DISABLED: "1" };

const POST_H1 = "Hello, world: why we built Acme Notes";
const HOME_H1 = "Notes that keep up with your team";
const BROWSER_ACCEPT = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";
const GOOGLEBOT_UA = "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)";
const GPTBOT_UA = "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)";

// ---------------------------------------------------------------------------------------------
// Output helpers

const color = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code, s) => (color ? `\x1b[${code}m${s}\x1b[0m` : s);
const green = (s) => paint(32, s);
const red = (s) => paint(31, s);
const yellow = (s) => paint(33, s);
const dim = (s) => paint(2, s);
const bold = (s) => paint(1, s);

function log(msg = "") {
  process.stdout.write(`${msg}\n`);
}

function snippet(text, max = 700) {
  if (text == null) return "(no body)";
  const s = String(text);
  return s.length > max ? `${s.slice(0, max)}\n... (${s.length - max} more chars)` : s;
}

function indent(text, prefix = "      ") {
  return String(text)
    .split("\n")
    .map((line) => prefix + line)
    .join("\n");
}

// ---------------------------------------------------------------------------------------------
// Process management

let server = null;
const serverLog = [];

function startServer() {
  const child = spawn(process.execPath, [nextBin, "start", "-p", String(PORT)], {
    cwd: appDir,
    env,
    stdio: ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32",
  });
  const onData = (chunk) => {
    const text = chunk.toString();
    for (const line of text.split("\n")) if (line.trim()) serverLog.push(line);
    if (serverLog.length > 400) serverLog.splice(0, serverLog.length - 400);
    if (VERBOSE) process.stdout.write(dim(text));
  };
  child.stdout.on("data", onData);
  child.stderr.on("data", onData);
  child.exited = new Promise((resolve) => child.on("exit", (code, signal) => resolve({ code, signal })));
  return child;
}

async function stopServer() {
  if (!server || server.exitCode !== null || server.signalCode !== null) return;
  const kill = (signal) => {
    try {
      if (process.platform !== "win32") process.kill(-server.pid, signal);
      else server.kill(signal);
    } catch {
      // already gone
    }
  };
  kill("SIGTERM");
  const timeout = new Promise((resolve) => setTimeout(() => resolve("timeout"), 5000));
  if ((await Promise.race([server.exited, timeout])) === "timeout") {
    kill("SIGKILL");
    await server.exited;
  }
}

function portInUse(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host: "localhost" });
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });
}

async function waitForServer(timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = "";
  while (Date.now() < deadline) {
    if (server.exitCode !== null) throw new Error(`next start exited early with code ${server.exitCode}`);
    try {
      const res = await get("/", { accept: BROWSER_ACCEPT }, 5_000);
      if (res.status === 200) return;
      lastError = `status ${res.status}`;
    } catch (err) {
      lastError = err.message;
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`server not ready after ${timeoutMs / 1000}s (${lastError})`);
}

// ---------------------------------------------------------------------------------------------
// HTTP: node:http so the request path is sent byte-for-byte (fetch/URL would normalize %2e%2e etc.)

function get(rawPath, headers = {}, timeoutMs = 30_000) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: "localhost", port: PORT, path: rawPath, method: "GET", headers: { "user-agent": "agent-ready-e2e", ...headers } },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () =>
          resolve({
            path: rawPath,
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          }),
        );
        res.on("error", reject);
      },
    );
    req.setTimeout(timeoutMs, () => req.destroy(new Error(`timeout after ${timeoutMs}ms for ${rawPath}`)));
    req.on("error", reject);
    req.end();
  });
}

function post(rawPath, json) {
  return new Promise((resolve, reject) => {
    const data = Buffer.from(JSON.stringify(json));
    const req = http.request(
      { host: "localhost", port: PORT, path: rawPath, method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "content-length": data.length } },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }));
        res.on("error", reject);
      },
    );
    req.setTimeout(60_000, () => req.destroy(new Error(`timeout for POST ${rawPath}`)));
    req.on("error", reject);
    req.end(data);
  });
}

const header = (res, name) => {
  const v = res.headers[name.toLowerCase()];
  return Array.isArray(v) ? v.join(", ") : (v ?? "");
};
const contentType = (res) => header(res, "content-type").toLowerCase();
const isMarkdown = (res) => contentType(res).startsWith("text/markdown");
const isHtml = (res) => contentType(res).startsWith("text/html");

// ---------------------------------------------------------------------------------------------
// Markdown helpers

function splitFrontmatter(md) {
  const m = /^﻿?---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(md);
  return m ? { frontmatter: m[1], body: md.slice(m[0].length) } : { frontmatter: "", body: md };
}

function linkTargets(md) {
  const targets = [];
  const re = /!?\[(?:[^\]\\]|\\.)*\]\(\s*<?([^)\s>]+)/g;
  for (let m; (m = re.exec(md)); ) targets.push(m[1]);
  return targets;
}

function wordCount(text) {
  return (text.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []).length;
}

// ---------------------------------------------------------------------------------------------
// Assertion runner

class AssertionFailure extends Error {
  constructor(message, details) {
    super(message);
    this.details = details;
  }
}

class Skip extends Error {}

function assert(condition, message, details) {
  if (!condition) throw new AssertionFailure(message, details);
}

function assertStatus(res, expected) {
  const list = Array.isArray(expected) ? expected : [expected];
  assert(
    list.includes(res.status),
    `GET ${res.path}: expected status ${list.join(" or ")}, got ${res.status}`,
    `content-type: ${contentType(res) || "(none)"}\n${snippet(res.body, 400)}`,
  );
}

function assertMarkdown(res) {
  assertStatus(res, 200);
  assert(
    isMarkdown(res),
    `GET ${res.path}: expected content-type text/markdown, got "${contentType(res) || "(none)"}"`,
    snippet(res.body, 400),
  );
}

const results = [];

async function test(name, fn) {
  const warnings = [];
  const notes = [];
  const warn = (msg) => warnings.push(msg);
  const note = (msg) => notes.push(msg);
  const started = Date.now();
  try {
    await fn({ warn, note });
    results.push({ name, status: "pass", warnings, ms: Date.now() - started });
  } catch (err) {
    if (err instanceof Skip) {
      results.push({ name, status: "skip", message: err.message, warnings, ms: Date.now() - started });
    } else {
      results.push({
        name,
        status: "fail",
        message: err instanceof AssertionFailure ? err.message : `${err?.name ?? "Error"}: ${err?.message ?? err}`,
        details: err instanceof AssertionFailure ? err.details : err?.stack,
        warnings,
        ms: Date.now() - started,
      });
    }
  }
  const r = results.at(-1);
  const label = { pass: green("PASS"), fail: red("FAIL"), skip: yellow("SKIP") }[r.status];
  log(`  ${label} ${name} ${dim(`(${r.ms}ms)`)}`);
  if (r.status !== "pass" && r.message) log(indent(r.message));
  if (r.status === "fail" && r.details) log(dim(indent(snippet(r.details))));
  for (const n of notes) log(dim(indent(n)));
  for (const w of warnings) log(indent(`${yellow("warn")} ${w}`));
}

// ---------------------------------------------------------------------------------------------
// CLI helpers

function runCli(url) {
  const res = spawnSync(process.execPath, [cliPath, "check", url, "--json"], {
    cwd: appDir,
    env,
    encoding: "utf8",
    timeout: 180_000,
  });
  if (res.error) throw res.error;
  const stdout = res.stdout ?? "";
  let json;
  try {
    json = JSON.parse(stdout);
  } catch {
    const start = stdout.indexOf("{");
    const end = stdout.lastIndexOf("}");
    if (start !== -1 && end > start) {
      try {
        json = JSON.parse(stdout.slice(start, end + 1));
      } catch {
        // fall through
      }
    }
  }
  assert(
    json && typeof json === "object",
    `agent-ready check ${url} --json did not print JSON (exit code ${res.status})`,
    `stdout:\n${snippet(stdout)}\nstderr:\n${snippet(res.stderr)}`,
  );
  return { json, exitCode: res.status, stdout, stderr: res.stderr ?? "" };
}

/** Finds the numeric overall score: top-level `score`, else the first `score` found breadth-first. */
function findScore(json) {
  if (typeof json.score === "number") return json.score;
  const queue = [json];
  while (queue.length) {
    const node = queue.shift();
    if (node && typeof node === "object") {
      if (typeof node.score === "number") return node.score;
      queue.push(...Object.values(node));
    }
  }
  return undefined;
}

/** All objects in the report that look like individual checks (have an id/name and a status). */
function findChecks(json) {
  const found = [];
  const visit = (node) => {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!node || typeof node !== "object") return;
    const id = [node.id, node.key, node.name, node.title, node.label].filter((v) => typeof v === "string").join(" ");
    const hasStatus = ["status", "result", "pass", "passed", "ok", "success"].some((k) => k in node);
    if (id && hasStatus) found.push({ id, node });
    Object.values(node).forEach(visit);
  };
  visit(json);
  return found;
}

function checkOutcome(node) {
  for (const key of ["status", "result"]) {
    if (typeof node[key] === "string") {
      const s = node[key].toLowerCase();
      if (/skip|n\/a|unavailable/.test(s)) return "skip";
      if (/fail|error|warn|bad/.test(s)) return "fail";
      if (/pass|ok|good|success/.test(s)) return "pass";
    }
  }
  for (const key of ["pass", "passed", "ok", "success"]) {
    if (typeof node[key] === "boolean") return node[key] ? "pass" : "fail";
  }
  if (node.skipped === true) return "skip";
  return "unknown";
}

// ---------------------------------------------------------------------------------------------
// The assertions

async function runAssertions() {
  let acceptMarkdown = "";

  await test("HTML page: 200 text/html with Link rel=alternate text/markdown header", async () => {
    const res = await get("/blog/hello-world", { accept: BROWSER_ACCEPT });
    assertStatus(res, 200);
    assert(isHtml(res), `expected text/html, got "${contentType(res)}"`);
    const link = header(res, "link");
    assert(link.includes(".md"), `Link header should point to the .md URL, got "${link || "(missing)"}"`);
    assert(link.includes("text/markdown"), `Link header should have type="text/markdown", got "${link || "(missing)"}"`);
    assert(/rel="?alternate"?/.test(link), `Link header should have rel="alternate", got "${link}"`);
  });

  await test("HTML page: <AgentLinks> renders <link rel=alternate type=text/markdown> in the document", async () => {
    const res = await get("/blog/hello-world", { accept: BROWSER_ACCEPT });
    const tags = res.body.match(/<link\b[^>]*>/g) ?? [];
    const tag = tags.find((t) => /type="text\/markdown"/.test(t) && /rel="alternate"/.test(t));
    assert(tag, "no <link rel=\"alternate\" type=\"text/markdown\"> tag found", tags.join("\n"));
    assert(/href="[^"]*\/blog\/hello-world\.md"/.test(tag), `link tag should point to /blog/hello-world.md: ${tag}`);
  });

  await test("Accept: text/markdown returns clean markdown for the blog post", async ({ warn }) => {
    const res = await get("/blog/hello-world", { accept: "text/markdown" });
    assertMarkdown(res);
    acceptMarkdown = res.body;
    const md = res.body;
    assert(md.trimStart().startsWith("---"), "markdown should start with YAML frontmatter (---)", snippet(md));
    const { frontmatter, body } = splitFrontmatter(md);
    assert(frontmatter, "frontmatter block is not closed with ---", snippet(md));
    assert(/^title:/m.test(frontmatter), "frontmatter should contain title:", frontmatter);
    const h1 = new RegExp(`^#\\s+${POST_H1.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`, "m");
    assert(h1.test(body), `markdown should contain the post H1 "# ${POST_H1}"`, snippet(body));
    assert(body.includes("Links over folders"), "markdown should contain the article body", snippet(body));
    assert(!/cookie/i.test(md), 'markdown should not contain the cookie banner ("cookie")', snippet(md, 1500));
    for (const junk of ["Start free trial", "Sign in", "All rights reserved", "Skip to content", "More from the blog"]) {
      assert(!md.includes(junk), `markdown should not contain nav/footer/aside text "${junk}"`, snippet(md, 1500));
    }
    const targets = linkTargets(body);
    assert(targets.length >= 3, `expected at least 3 links/images in the markdown, found ${targets.length}`, snippet(body));
    const relative = targets.filter((t) => !/^(https?:\/\/|mailto:|#)/i.test(t));
    assert(relative.length === 0, `all links should be absolute; relative: ${relative.join(", ")}`, snippet(body));
    assert(targets.includes(`${SITE_URL}/docs/getting-started`), `expected absolute link ${SITE_URL}/docs/getting-started`, targets.join("\n"));
    assert(targets.includes(`${SITE_URL}/images/hello-world.svg`), `expected absolute image ${SITE_URL}/images/hello-world.svg`, targets.join("\n"));
    assert(
      targets.includes(`${SITE_URL}/blog/offline-first-sync`),
      `relative href "offline-first-sync" should resolve to ${SITE_URL}/blog/offline-first-sync`,
      targets.join("\n"),
    );
    assert(/^\s*[-*+]\s+(\*\*|__)Wikis(\*\*|__)/m.test(body), "unordered list with bold text should survive", snippet(body));
    assert(/^\s*1\.\s+(\*\*|__)Local first\.(\*\*|__)/m.test(body), "ordered list should survive", snippet(body));
    const vary = header(res, "vary").toLowerCase();
    assert(vary.includes("accept"), `markdown response should send Vary: Accept, got "${vary || "(missing)"}"`);
    assert(!/noindex|none/i.test(header(res, "x-robots-tag")), "markdown must not send a restrictive X-Robots-Tag (agent scanners fail it)");
    assert(header(res, "link").includes(`<${SITE_URL}/blog/hello-world>; rel="canonical"`), `markdown should point to the HTML page with rel=canonical, got "${header(res, "link")}"`);
    assert(/^\d+$/.test(header(res, "x-markdown-tokens")), "markdown should send x-markdown-tokens");
    assert(header(res, "content-signal") === "search=yes, ai-input=yes, ai-train=no", `Content-Signal header, got "${header(res, "content-signal")}"`);
    if (!/s-maxage/.test(header(res, "cache-control"))) {
      warn(`Cache-Control is "${header(res, "cache-control")}", expected s-maxage=3600, stale-while-revalidate=86400`);
    }
  });

  await test("/blog/hello-world.md returns the same markdown", async ({ warn }) => {
    const res = await get("/blog/hello-world.md");
    assertMarkdown(res);
    if (!acceptMarkdown) throw new Skip("Accept: text/markdown test failed, nothing to compare with");
    if (res.body !== acceptMarkdown) {
      const a = splitFrontmatter(acceptMarkdown);
      const b = splitFrontmatter(res.body);
      assert(a.body.trim() === b.body.trim(), ".md body differs from the Accept: text/markdown body", snippet(res.body));
      warn("frontmatter differs between .md and Accept: text/markdown responses");
    }
  });

  await test("/index.md returns the home page as markdown", async () => {
    const res = await get("/index.md");
    assertMarkdown(res);
    assert(res.body.trimStart().startsWith("---"), "markdown should start with frontmatter", snippet(res.body));
    const homeText = [HOME_H1, "Why teams switch to Acme Notes", "Works offline", "How it works"];
    assert(
      homeText.some((t) => res.body.includes(t)),
      `home markdown should contain home page content (one of: ${homeText.join(" | ")})`,
      snippet(res.body),
    );
  });

  await test("/docs/getting-started.md has a GFM table and fenced code blocks with language", async () => {
    const res = await get("/docs/getting-started.md");
    assertMarkdown(res);
    const md = res.body;
    assert(/^\s*\|.*\|.*\|\s*$/m.test(md), "expected a GFM table row (| a | b |)", snippet(md, 2000));
    assert(/^\s*\|?\s*:?-{3,}:?\s*\|/m.test(md), "expected a GFM table separator row (| --- |)", snippet(md, 2000));
    assert(/\|\s*Markdown folder\s*\|/.test(md), "table cell content should survive", snippet(md, 2000));
    assert(/^(```|~~~)/m.test(md), "expected a fenced code block", snippet(md, 2000));
    assert(/^(```|~~~)\s*(bash|ts)\s*$/m.test(md), "fenced code block should keep its language (```bash / ```ts)", snippet(md, 2000));
    assert(md.includes("brew install --cask acme-notes"), "code block content should survive", snippet(md, 2000));
  });

  await test("/llms.txt lists public pages as .md links and skips excluded ones", async () => {
    const res = await get("/llms.txt");
    assertStatus(res, 200);
    assert(contentType(res).startsWith("text/plain"), `expected text/plain, got "${contentType(res)}"`);
    const txt = res.body;
    assert(txt.startsWith("# "), "llms.txt should start with an H1 (# Title)", snippet(txt));
    assert(/\]\([^)\s]+\.md\)/.test(txt), "llms.txt should link to .md URLs", snippet(txt));
    assert(txt.includes(`${SITE_URL}/blog/hello-world.md`), `llms.txt should link ${SITE_URL}/blog/hello-world.md`, snippet(txt, 2000));
    assert(txt.includes(`${SITE_URL}/docs/getting-started.md`), "llms.txt should link the docs page", snippet(txt, 2000));
    assert(!txt.includes("/dashboard"), "llms.txt must not list /dashboard (excluded)", snippet(txt, 2000));
  });

  await test("/llms-full.txt contains the content of several pages", async () => {
    const res = await get("/llms-full.txt", {}, 120_000);
    assertStatus(res, 200);
    const txt = res.body;
    const pages = {
      "/blog/hello-world": "Links over folders",
      "/blog/offline-first-sync": "Merging text with a CRDT",
      "/blog/keyboard-shortcuts": "Quick capture from anywhere",
      "/docs/getting-started": "Supported import formats",
      "/pricing": "Simple pricing for teams of every size",
    };
    const present = Object.entries(pages).filter(([, phrase]) => txt.includes(phrase)).map(([p]) => p);
    assert(present.length >= 2, `expected content from at least 2 pages, found ${present.length} (${present.join(", ") || "none"})`, snippet(txt, 1500));
    assert(!txt.includes("Edits this week"), "llms-full.txt must not include /dashboard content", snippet(txt, 1500));
  });

  await test("Googlebot always gets HTML", async () => {
    const res = await get("/blog/hello-world", { "user-agent": GOOGLEBOT_UA, accept: BROWSER_ACCEPT });
    assertStatus(res, 200);
    assert(isHtml(res), `Googlebot should get text/html, got "${contentType(res)}"`);
  });

  await test("AI bots get HTML unless serveMarkdownToBots opts them in", async () => {
    const res = await get("/blog/hello-world", { "user-agent": GPTBOT_UA, accept: "*/*" });
    assertStatus(res, 200);
    assert(isHtml(res), `GPTBot without opt-in should get text/html, got "${contentType(res)}"`);
  });

  await test("Excluded /dashboard never gets a markdown version", async ({ warn }) => {
    const res = await get("/dashboard", { accept: "text/markdown" });
    assert(!isMarkdown(res), `Accept: text/markdown on /dashboard must not return markdown (status ${res.status})`, snippet(res.body));
    if (res.status !== 404) {
      assert(res.status === 200 && isHtml(res), `expected 404 (or the untouched HTML page), got ${res.status}`, snippet(res.body));
      warn("Accept: text/markdown on /dashboard served the HTML page (not rewritten) instead of 404; the contract allows either");
    }
    assertStatus(await get("/dashboard.md"), 404);
    assertStatus(await get("/agent-ready/dashboard"), 404);
    assertStatus(await get("/agent-ready/dashboard/settings"), 404);
  });

  await test("Client-only page produces nearly empty markdown (known limitation)", async ({ note }) => {
    const res = await get("/client-only.md");
    assertMarkdown(res);
    const { body } = splitFrontmatter(res.body);
    for (const clientText of ["Live activity feed", "Q3 launch checklist"]) {
      assert(!body.includes(clientText), `"${clientText}" is rendered in the browser only and should not be in the markdown`, snippet(body));
    }
    const words = wordCount(body);
    assert(words < 100, `expected nearly empty markdown (< 100 words), got ${words} words`, snippet(body));
    note(`client-only markdown body: ${words} words`);
  });

  await test("Internal route rejects traversal and absolute URLs", async () => {
    const cases = [
      ["/agent-ready/..%2f..%2fetc/passwd", [404]],
      ["/agent-ready/https:%2f%2fevil.com", [404]],
      ["/agent-ready/%2F%2Fevil.com", [404]],
      ["/agent-ready/..%2F..%2F..%2Fetc%2Fpasswd", [404]],
      ["/agent-ready/%2e%2e/%2e%2e/etc/passwd", [400, 404]],
      ["/..%2f..%2fetc/passwd.md", [400, 404]],
    ];
    const failures = [];
    for (const [p, expected] of cases) {
      const res = await get(p, { accept: "text/markdown" });
      const leaked = /root:.*:0:0:/.test(res.body);
      if (!expected.includes(res.status) || leaked) {
        failures.push(`${p} -> ${res.status}${leaked ? " (body looks like it fetched the target!)" : ""}, expected ${expected.join("/")}`);
      }
    }
    assert(failures.length === 0, failures.join("\n"));
  });

  await test("A browser opening a .md URL still gets markdown", async () => {
    const res = await get("/blog/hello-world.md", { accept: "text/html,application/xhtml+xml" });
    assertMarkdown(res);
  });

  await test("Accept: text/markdown;q=0 gets HTML", async () => {
    const res = await get("/blog/hello-world", { accept: "text/markdown;q=0, text/html" });
    assert(contentType(res).startsWith("text/html"), `expected HTML, got ${contentType(res)}`);
  });

  await test("Hand-written markdown (markdown.dir) replaces the converted /pricing", async () => {
    const res = await get("/pricing.md");
    assertMarkdown(res);
    assert(res.body.includes("Hand-written for agents"), "expected agent/pricing.md content", snippet(res.body));
    const neg = await get("/pricing", { accept: "text/markdown" });
    assert(neg.body === res.body, "Accept negotiation should serve the same hand-written file");
  });

  await test("/robots.txt names AI bots and carries Content-Signal", async () => {
    const res = await get("/robots.txt");
    assert(res.status === 200 && contentType(res).startsWith("text/plain"), `status ${res.status} ${contentType(res)}`);
    for (const bot of ["GPTBot", "ClaudeBot", "PerplexityBot", "Google-Extended"]) assert(res.body.includes(`User-agent: ${bot}`), `missing ${bot}`);
    assert(/Content-Signal: search=yes, ai-input=yes, ai-train=no/.test(res.body), "missing Content-Signal", snippet(res.body));
    assert(/Disallow: \/dashboard/.test(res.body), "missing Disallow: /dashboard");
    // Points agents (and crawlers) at the agent-friendly entry points and the sitemap.
    assert(res.body.includes(`${SITE_URL}/sitemap.md`) && res.body.includes(`${SITE_URL}/llms.txt`), "missing agent hints", snippet(res.body));
    assert(res.body.includes(`Sitemap: ${SITE_URL}/sitemap.xml`), "missing Sitemap line");
  });

  await test("The app's own sitemap.xml is kept; sitemap.md groups pages with descriptions", async () => {
    const xml = await get("/sitemap.xml");
    assert(xml.status === 200 && /<urlset/.test(xml.body), `sitemap.xml status ${xml.status}`);
    assert(xml.body.includes("<priority>"), "sitemap.xml is not the app's own (app/sitemap.ts sets priority)");
    const md = await get("/sitemap.md");
    assert(md.status === 200 && contentType(md).startsWith("text/markdown"), `status ${md.status} ${contentType(md)}`);
    assert(/^## Blog$/m.test(md.body), "no Blog section", snippet(md.body));
    assert(md.body.includes(`(${SITE_URL}/blog/hello-world.md): Our notes were spread`), "post link without description", snippet(md.body));
    assert(!md.body.includes("/dashboard"), "excluded page listed");
  });

  await test("Agent Skills index is valid v0.2 and its digest matches the served SKILL.md", async () => {
    const res = await get("/.well-known/agent-skills/index.json");
    assert(res.status === 200 && contentType(res).includes("json"), `status ${res.status} ${contentType(res)}`);
    const idx = JSON.parse(res.body);
    assert(idx.$schema === "https://schemas.agentskills.io/discovery/0.2.0/schema.json", "wrong $schema");
    const skill = idx.skills[0];
    const md = await get(new URL(skill.url).pathname);
    assert(md.status === 200, `SKILL.md status ${md.status}`);
    const { createHash } = await import("node:crypto");
    const digest = `sha256:${createHash("sha256").update(md.body, "utf8").digest("hex")}`;
    assert(digest === skill.digest, `digest mismatch: index ${skill.digest}, served ${digest}`);
  });

  await test("ARD catalog, API catalog, OpenAPI and sitemap.md are served", async () => {
    const ard = await get("/.well-known/ard.json");
    assert(ard.status === 200 && JSON.parse(ard.body).entries.every((e) => /^urn:air:/.test(e.identifier)), "bad ARD catalog");
    const cat = await get("/.well-known/api-catalog");
    assert(contentType(cat).startsWith("application/linkset+json"), `api-catalog type ${contentType(cat)}`);
    assert(Array.isArray(JSON.parse(cat.body).linkset), "api-catalog must be a linkset");
    const oa = await get("/.well-known/openapi.json");
    assert(JSON.parse(oa.body).openapi === "3.1.0", "bad OpenAPI");
    const home = await get("/");
    assert(header(home, "link").includes('rel="api-catalog"'), "home page should advertise rel=api-catalog");
    const sm = await get("/sitemap.md");
    assert(sm.status === 200 && /\]\(http:\/\/localhost:\d+\/pricing\.md\)/.test(sm.body), "sitemap.md should link .md pages", snippet(sm.body));
  });

  await test("Markdown responses carry an ETag and answer If-None-Match with 304", async () => {
    const first = await get("/blog/hello-world", { accept: "text/markdown" });
    assertMarkdown(first);
    const etag = header(first, "etag");
    assert(/^W\/"/.test(etag), `expected a weak ETag, got "${etag}"`);
    assert(header(first, "server-timing") !== "", "missing Server-Timing");
    const again = await get("/blog/hello-world", { accept: "text/markdown", "if-none-match": etag });
    assert(again.status === 304 && again.body === "", `expected an empty 304, got ${again.status}`);
    const llms = await get("/llms.txt");
    const llms304 = await get("/llms.txt", { "if-none-match": header(llms, "etag") });
    assert(llms304.status === 304, `llms.txt: expected 304, got ${llms304.status}`);
  });

  await test("Preview is off in production unless enabled", async () => {
    const list = await get("/agent-ready/.preview");
    assert(list.status === 404, `expected 404 in production, got ${list.status}`);
  });

  await test("The internal route can't be requested directly", async () => {
    const res = await get("/agent-ready/pricing", { accept: "text/markdown" });
    assert(res.status === 404, `expected 404, got ${res.status}`, snippet(res.body));
  });

  await test("MCP server: initialize, list tools, search and read pages", async () => {
    const rpc = async (body) => {
      const r = await post("/mcp", body);
      assert(r.status === 200, `status ${r.status}`, snippet(r.body));
      return JSON.parse(r.body);
    };
    const init = await rpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "e2e", version: "1" } } });
    assert(init.result?.protocolVersion === "2025-06-18", "initialize failed", JSON.stringify(init));
    const tools = await rpc({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    assert(tools.result.tools.length === 3, "expected 3 tools");
    const search = await rpc({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "search_pages", arguments: { query: "pricing team" } } });
    assert(/\/pricing/.test(search.result.content[0].text), "search should find /pricing", search.result.content[0].text);
    const read = await rpc({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "read_page", arguments: { path: "/pricing" } } });
    assert(read.result.content[0].text.includes("Hand-written for agents"), "read_page should serve the hand-written pricing page");
    const secret = await rpc({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "read_page", arguments: { path: "/dashboard" } } });
    assert(secret.result.isError === true, "read_page must refuse /dashboard");
    const card = JSON.parse((await get("/.well-known/mcp/server-card.json")).body);
    assert(card.transport?.url?.endsWith("/mcp"), "server card should point at /mcp");
  });

  await test("agent-ready check passes the agent-discovery checks", async ({ note }) => {
    assert(existsSync(cliPath), `CLI not built: ${cliPath}`);
    const { json, stdout } = runCli(`${BASE}/blog/hello-world`);
    const checks = Array.isArray(json?.checks) ? json.checks : [];
    for (const id of ["markdown-headers", "content-signal", "sitemap", "not-found", "agent-skills"]) {
      const c = checks.find((x) => x.id === id);
      assert(c && c.status === "pass", `${id}: ${c ? `${c.status}: ${c.detail}` : "missing"}`, snippet(stdout, 1500));
    }
    note(`score: ${json?.score}`);
  });

  await test("agent-ready check on the blog post scores >= 80", async ({ note }) => {
    assert(existsSync(cliPath), `CLI not built: ${cliPath}`);
    const { json, exitCode, stdout } = runCli(`${BASE}/blog/hello-world`);
    const score = findScore(json);
    assert(typeof score === "number", "no numeric score in the --json output", snippet(stdout, 1500));
    assert(score >= 80, `expected score >= 80, got ${score}`, snippet(JSON.stringify(json, null, 2), 2500));
    assert(exitCode === 0, `check exited with ${exitCode} without --min`, snippet(stdout, 1500));
    note(`score: ${score}`);
  });

  await test("agent-ready check flags /client-only as not server-rendered", async ({ note }) => {
    assert(existsSync(cliPath), `CLI not built: ${cliPath}`);
    const { json, stdout } = runCli(`${BASE}/client-only`);
    const checks = findChecks(json);
    const ssr = checks.find(({ id }) => /server.?render|ssr|rendered.?text|text.?ratio|client.?render|javascript|hydrat/i.test(id));
    assert(ssr, `no server-rendered-text check found in the report (checks: ${checks.map((c) => c.id).join(", ") || "none"})`, snippet(stdout, 2000));
    const outcome = checkOutcome(ssr.node);
    if (outcome === "skip") {
      const msg = `server-rendered-text check was skipped (Playwright not importable?): ${JSON.stringify(ssr.node)}`;
      if (REQUIRE_PLAYWRIGHT) assert(false, msg);
      throw new Skip(msg);
    }
    assert(outcome === "fail", `expected the server-rendered-text check to fail on /client-only, got "${outcome}"`, JSON.stringify(ssr.node, null, 2));
    const score = findScore(json);
    if (typeof score === "number") note(`score: ${score}`);
  });
}

// ---------------------------------------------------------------------------------------------
// Main

async function main() {
  log(bold("agent-ready e2e"));
  log(dim(`app: ${appDir}`));
  log(dim(`site: ${SITE_URL}  server: ${BASE}`));

  if (!existsSync(path.join(pkgDir, "dist/next/index.js"))) {
    log(red(`\nThe agent-ready package is not built (${path.join(pkgDir, "dist")} missing). Run \`pnpm build\` first.`));
    return 1;
  }

  if (BUILD) {
    log(`\n${bold("Building")} ${dim("next build")}`);
    const res = spawnSync(process.execPath, [nextBin, "build"], { cwd: appDir, env, stdio: "inherit" });
    if (res.status !== 0) {
      log(red(`\nnext build failed (exit code ${res.status ?? res.signal})`));
      return 1;
    }
  } else if (!existsSync(path.join(appDir, ".next"))) {
    log(red("\n--no-build was passed but there is no .next directory. Run `next build` first."));
    return 1;
  }

  if (await portInUse(PORT)) {
    log(red(`\nPort ${PORT} is already in use. Stop whatever is running there or set PORT.`));
    return 1;
  }

  log(`\n${bold("Starting")} ${dim(`next start -p ${PORT}`)}`);
  server = startServer();
  try {
    await waitForServer();
  } catch (err) {
    log(red(`\n${err.message}`));
    log(dim(indent(serverLog.slice(-40).join("\n"))));
    return 1;
  }

  log(`\n${bold("Assertions")}`);
  await runAssertions();

  const failed = results.filter((r) => r.status === "fail");
  const skipped = results.filter((r) => r.status === "skip");
  const passed = results.filter((r) => r.status === "pass");
  const warnings = results.flatMap((r) => r.warnings);

  log("");
  log(
    `${bold("Summary")}: ${green(`${passed.length} passed`)}, ${failed.length ? red(`${failed.length} failed`) : "0 failed"}, ` +
      `${skipped.length} skipped, ${warnings.length} warning${warnings.length === 1 ? "" : "s"}`,
  );
  if (failed.length) {
    log(red("\nFailed:"));
    for (const r of failed) log(`  - ${r.name}\n${indent(r.message, "      ")}`);
    log(dim("\nLast server log lines:"));
    log(dim(indent(serverLog.slice(-25).join("\n") || "(empty)")));
    return 1;
  }
  return 0;
}

let exitCode = 1;
const cleanup = async () => {
  await stopServer();
};
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, async () => {
    await cleanup();
    process.exit(130);
  });
}

try {
  exitCode = await main();
} catch (err) {
  log(red(`\nUnexpected error: ${err?.stack ?? err}`));
  exitCode = 1;
} finally {
  await cleanup();
}
process.exit(exitCode);
