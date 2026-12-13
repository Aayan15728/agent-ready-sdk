import { describe, expect, it } from "vitest";
import { checkAiBots, isAllowed, parseRobotsTxt, rulesFor } from "../../src/cli/robots.js";

const blocked = (txt: string, path = "/") =>
  checkAiBots(parseRobotsTxt(txt), path)
    .filter((b) => !b.allowed)
    .map((b) => b.bot);

describe("parseRobotsTxt", () => {
  it("groups consecutive user-agent lines and strips comments", () => {
    const r = parseRobotsTxt(`# hello
User-agent: GPTBot   # OpenAI
User-Agent: ClaudeBot
Disallow: /private

user-agent: *
Crawl-delay: 5
Allow: /
Sitemap: https://example.com/sitemap.xml
`);
    expect(r.groups).toHaveLength(2);
    expect(r.groups[0]!.agents).toEqual(["gptbot", "claudebot"]);
    expect(r.groups[0]!.rules).toEqual([{ allow: false, pattern: "/private" }]);
    expect(r.groups[1]!.agents).toEqual(["*"]);
    expect(r.sitemaps).toEqual(["https://example.com/sitemap.xml"]);
  });

  it("starts a new group when a user-agent follows rules", () => {
    const r = parseRobotsTxt("User-agent: a\nDisallow: /x\nUser-agent: b\nDisallow: /y\n");
    expect(r.groups.map((g) => g.agents)).toEqual([["a"], ["b"]]);
  });

  it("handles CRLF, BOM and version suffixes on user-agent tokens", () => {
    const r = parseRobotsTxt("﻿User-agent: GPTBot/1.1\r\nDisallow: /\r\n");
    expect(r.groups[0]!.agents).toEqual(["gptbot"]);
    expect(isAllowed(r, "GPTBot", "/")).toBe(false);
  });

  it("ignores rules before any user-agent and empty disallow", () => {
    const r = parseRobotsTxt("Disallow: /\nUser-agent: *\nDisallow:\n");
    expect(r.groups[0]!.rules).toEqual([]);
    expect(isAllowed(r, "GPTBot", "/")).toBe(true);
  });
});

describe("AI bot blocking", () => {
  it("reports nothing blocked for an empty robots.txt", () => {
    expect(blocked("")).toEqual([]);
  });

  it("detects a specific bot group with Disallow: /", () => {
    expect(blocked("User-agent: GPTBot\nDisallow: /\n\nUser-agent: *\nAllow: /\n")).toEqual(["GPTBot"]);
  });

  it("is case-insensitive on user-agent and directive names", () => {
    expect(blocked("user-agent: claudebot\nDISALLOW: /\n")).toEqual(["ClaudeBot"]);
  });

  it("applies * to bots without their own group", () => {
    expect(blocked("User-agent: *\nDisallow: /\n")).toEqual([
      "GPTBot",
      "OAI-SearchBot",
      "ChatGPT-User",
      "ClaudeBot",
      "Claude-SearchBot",
      "PerplexityBot",
      "Google-Extended",
    ]);
  });

  it("a bot's own group overrides *, even if empty of rules", () => {
    const txt = "User-agent: *\nDisallow: /\n\nUser-agent: GPTBot\nUser-agent: ClaudeBot\nAllow: /\n";
    const b = blocked(txt);
    expect(b).not.toContain("GPTBot");
    expect(b).not.toContain("ClaudeBot");
    expect(b).toContain("PerplexityBot");
    expect(rulesFor(parseRobotsTxt(txt), "GPTBot").matched).toBe("exact");
  });

  it("merges multiple groups for the same agent", () => {
    const r = parseRobotsTxt("User-agent: GPTBot\nAllow: /a\n\nUser-agent: GPTBot\nDisallow: /\n");
    expect(isAllowed(r, "GPTBot", "/")).toBe(false);
    expect(isAllowed(r, "GPTBot", "/a/page")).toBe(true);
  });

  it("partial disallows do not block the homepage", () => {
    expect(blocked("User-agent: GPTBot\nDisallow: /admin\n")).toEqual([]);
    expect(blocked("User-agent: GPTBot\nDisallow: /admin\n", "/admin/users")).toEqual(["GPTBot"]);
  });

  it("does not treat Googlebot rules as Google-Extended rules", () => {
    expect(blocked("User-agent: Googlebot\nDisallow: /\n")).toEqual([]);
    expect(blocked("User-agent: Google-Extended\nDisallow: /\n")).toEqual(["Google-Extended"]);
  });
});

describe("isAllowed rule matching", () => {
  const r = parseRobotsTxt(`User-agent: *
Disallow: /private
Allow: /private/public
Disallow: /*.pdf$
Disallow: /tmp*
Allow: /$
Disallow: /
`);

  it("uses the longest matching rule", () => {
    expect(isAllowed(r, "x", "/private/secret")).toBe(false);
    expect(isAllowed(r, "x", "/private/public/page")).toBe(true);
  });

  it("supports $ end anchors and * wildcards", () => {
    expect(isAllowed(r, "x", "/")).toBe(true);
    expect(isAllowed(r, "x", "/docs/file.pdf")).toBe(false);
    expect(isAllowed(r, "x", "/tmpfiles")).toBe(false);
    expect(isAllowed(r, "x", "/other")).toBe(false);
  });

  it("prefers allow on equal-length ties", () => {
    const t = parseRobotsTxt("User-agent: *\nDisallow: /page\nAllow: /page\n");
    expect(isAllowed(t, "x", "/page")).toBe(true);
  });
});
