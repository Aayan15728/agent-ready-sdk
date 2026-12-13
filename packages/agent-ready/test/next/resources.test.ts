import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { resolveOptions } from "../../src/next/config.js";
import {
  AGENT_SKILLS_SCHEMA,
  AI_BOTS,
  buildApiCatalog,
  buildArdCatalog,
  buildRobotsTxt,
  buildSkillMd,
  buildSkillsIndex,
  readOverride,
  sha256,
  skillMdPath,
  skillName,
} from "../../src/next/resources.js";
import { buildLinkHeaders, buildRewrites } from "../../src/next/with-agent.js";

const SITE = "https://acme.example";

describe("robots.txt", () => {
  it("names every known AI bot, repeats disallows per group and writes the Content-Signal", () => {
    const cfg = resolveOptions({
      siteUrl: SITE,
      robots: { disallow: ["/dashboard"] },
      contentSignals: { search: true, aiInput: true, aiTrain: false },
    });
    const txt = buildRobotsTxt(cfg);
    for (const bot of AI_BOTS) expect(txt).toContain(`User-agent: ${bot}\n`);
    expect(txt.match(/Content-Signal: search=yes, ai-input=yes, ai-train=no/g)?.length).toBe(2);
    expect(txt.match(/Disallow: \/dashboard/g)?.length).toBe(2);
    expect(txt).toContain(`Sitemap: ${SITE}/sitemap.xml`);
  });

  it("supports per-bot stances, including unknown bots", () => {
    const cfg = resolveOptions({ siteUrl: SITE, robots: { aiBots: { GPTBot: "disallow", NewBot: "disallow" } }, contentSignals: false });
    const txt = buildRobotsTxt(cfg);
    const blocked = txt.slice(txt.lastIndexOf("User-agent: GPTBot"));
    expect(blocked).toContain("User-agent: NewBot");
    expect(blocked).toContain("Disallow: /");
    expect(txt).not.toContain("Content-Signal");
  });

  it("rejects invalid stances", () => {
    expect(() => resolveOptions({ siteUrl: SITE, robots: { aiBots: "maybe" as never } })).toThrow(/allow/);
  });
});

describe("Agent Skills index", () => {
  const cfg = resolveOptions({ siteUrl: SITE, siteName: "Acme Notes" });
  it("uses a valid skill name and the v0.2 schema", () => {
    expect(skillName(cfg)).toBe("read-acme-notes");
    expect(skillName(cfg)).toMatch(/^(?!-)(?!.*--)[a-z0-9-]{1,64}(?<!-)$/);
    const md = buildSkillMd(cfg);
    const idx = buildSkillsIndex(cfg, md);
    expect(idx.$schema).toBe(AGENT_SKILLS_SCHEMA);
    expect(idx.skills[0]).toMatchObject({ name: "read-acme-notes", type: "skill-md", url: `${SITE}${skillMdPath(cfg)}` });
    expect(idx.skills[0]!.digest).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(idx.skills[0]!.description.length).toBeLessThanOrEqual(1024);
  });

  it("digests exactly the SKILL.md bytes that are served", () => {
    const md = buildSkillMd(cfg);
    expect(buildSkillsIndex(cfg, md).skills[0]!.digest).toBe(sha256(buildSkillMd(cfg)));
    expect(md).toMatch(/^---\nname: read-acme-notes\ndescription: /);
  });

  it("describes only the ways markdown is actually served", () => {
    const off = resolveOptions({ siteUrl: SITE, markdown: { suffix: false } });
    const md = buildSkillMd(off);
    expect(md).toContain("Accept: text/markdown");
    expect(md).not.toContain("index.md");
  });

  it("derives a valid name from a host with a port", () => {
    expect(skillName(resolveOptions({ siteUrl: "http://localhost:3000" }))).toBe("read-localhost-3000");
  });
});

describe("ARD catalog", () => {
  it("lists real resources with urn:air ids, names, media types and one url each", () => {
    const cat = buildArdCatalog(resolveOptions({ siteUrl: SITE, apiCatalog: true }));
    expect(cat.specVersion).toBe("0.91");
    // llms.txt, llms-full.txt, sitemap.md, skills, MCP server, API catalog
    expect(cat.entries.length).toBe(6);
    for (const e of cat.entries) {
      expect(e.identifier).toMatch(/^urn:air:/);
      expect(e.displayName).toBeTruthy();
      expect(e.mediaType).toBeTruthy();
      expect(e.url).toMatch(/^https:\/\/acme\.example\//);
    }
  });

  it("leaves out llms.txt entries when the site does not serve llms.txt", () => {
    const cat = buildArdCatalog(resolveOptions({ siteUrl: SITE, llmsTxt: false }));
    expect(cat.entries.map((e) => e.displayName)).not.toContain("llms.txt");
  });
});

describe("API catalog", () => {
  it("is an RFC 9727 linkset pointing at the OpenAPI description", () => {
    const cat = buildApiCatalog(resolveOptions({ siteUrl: SITE, apiCatalog: true }));
    expect(cat.linkset[0]).toMatchObject({ anchor: `${SITE}/` });
    expect(JSON.stringify(cat)).toContain("/.well-known/openapi.json");
  });
});

describe("dual markdown toggles", () => {
  it("suffix off: no .md rewrites and the alternate link is the page itself", () => {
    const cfg = resolveOptions({ siteUrl: SITE, markdown: { suffix: false } });
    expect(buildRewrites(cfg).some((r) => r.destination.includes("/agent-ready/.md"))).toBe(false);
    const link = buildLinkHeaders(cfg).find((r) => r.source === "/")!.headers.find((h) => h.key === "Link")!.value;
    expect(link).toContain('</>; rel="alternate"; type="text/markdown"');
  });

  it("negotiation off: no Accept rewrites", () => {
    const cfg = resolveOptions({ siteUrl: SITE, markdown: { negotiation: false } });
    expect(buildRewrites(cfg).some((r) => r.has?.some((h) => h.key === "accept"))).toBe(false);
    expect(buildRewrites(cfg).some((r) => r.destination.includes("/agent-ready/.md"))).toBe(true);
  });

  it("both off: no alternate link, still serves discovery resources", () => {
    const cfg = resolveOptions({ siteUrl: SITE, markdown: { negotiation: false, suffix: false } });
    const all = JSON.stringify(buildLinkHeaders(cfg));
    expect(all).not.toContain("alternate");
    expect(buildRewrites(cfg).map((r) => r.source)).toContain("/.well-known/agent-skills/index.json");
  });

  it("adds the Content-Signal header to HTML pages when configured", () => {
    const cfg = resolveOptions({ siteUrl: SITE, contentSignals: { search: true, aiTrain: false } });
    const home = buildLinkHeaders(cfg).find((r) => r.source === "/")!;
    expect(home.headers).toContainEqual({ key: "Content-Signal", value: "search=yes, ai-train=no" });
  });

  it("rejects a markdown dir outside the project", () => {
    expect(() => resolveOptions({ siteUrl: SITE, markdown: { dir: "../secrets" } })).toThrow(/relative folder/);
    expect(() => resolveOptions({ siteUrl: SITE, markdown: { dir: "/etc" } })).toThrow(/relative folder/);
  });
});

describe("hand-written markdown overrides", () => {
  const root = mkdtempSync(join(tmpdir(), "agent-ready-md-"));
  mkdirSync(join(root, "agent/blog"), { recursive: true });
  writeFileSync(join(root, "agent/index.md"), "# Home by hand\n");
  writeFileSync(join(root, "agent/blog/post.md"), "# Post by hand\n");
  writeFileSync(join(root, "secret.md"), "nope");
  const cfg = resolveOptions({ siteUrl: SITE, markdown: { dir: "agent" } });

  it("maps paths to files", async () => {
    expect(await readOverride(cfg, "/", root)).toBe("# Home by hand\n");
    expect(await readOverride(cfg, "/blog/post", root)).toBe("# Post by hand\n");
    expect(await readOverride(cfg, "/missing", root)).toBeNull();
  });

  it("never reads outside the folder", async () => {
    expect(await readOverride(cfg, "/..%2Fsecret", root)).toBeNull();
    expect(await readOverride(cfg, "/../secret", root)).toBeNull();
  });

  it("is off without markdown.dir", async () => {
    expect(await readOverride(resolveOptions({ siteUrl: SITE }), "/", root)).toBeNull();
  });
});

describe("robots.txt and sitemaps are optional", () => {
  const rewrites = (cfg: ReturnType<typeof resolveOptions>) => buildRewrites(cfg).map((r) => r.source);

  it("are all on by default", () => {
    const cfg = resolveOptions({ siteUrl: SITE });
    expect(cfg.robots).not.toBeNull();
    expect(cfg.sitemap).toBe("generate");
    expect(cfg.sitemapMd).toBe(true);
    expect(rewrites(cfg)).toEqual(expect.arrayContaining(["/robots.txt", "/sitemap.xml", "/sitemap.md"]));
  });

  it("robots: false and sitemap: false turn every generated file off, and nothing links to them", () => {
    const cfg = resolveOptions({ siteUrl: SITE, robots: false, sitemap: false });
    expect(cfg.robots).toBeNull();
    expect(cfg.sitemap).toBe("off");
    expect(cfg.sitemapMd).toBe(false);
    for (const path of ["/robots.txt", "/sitemap.xml", "/sitemap.md"]) expect(rewrites(cfg)).not.toContain(path);
    const everything = JSON.stringify([buildSkillMd(cfg), buildArdCatalog(cfg), buildApiCatalog(cfg)]);
    expect(everything).not.toContain("sitemap.md");
  });

  it("keeps the project's own sitemap.xml even with sitemap: false", () => {
    const cfg = resolveOptions({ siteUrl: SITE, sitemap: false }, { sitemap: true });
    expect(cfg.sitemap).toBe("own");
    expect(buildRobotsTxt(resolveOptions({ siteUrl: SITE, sitemap: false }, { sitemap: true }))).toContain(`Sitemap: ${SITE}/sitemap.xml`);
  });

  it("each sitemap can be turned off on its own", () => {
    const noXml = resolveOptions({ siteUrl: SITE, sitemap: { xml: false } });
    expect([noXml.sitemap, noXml.sitemapMd]).toEqual(["off", true]);
    expect(rewrites(noXml)).not.toContain("/sitemap.xml");
    expect(rewrites(noXml)).toContain("/sitemap.md");
    expect(buildRobotsTxt(noXml)).not.toContain("Sitemap:");

    const noMd = resolveOptions({ siteUrl: SITE, sitemap: { markdown: false } });
    expect([noMd.sitemap, noMd.sitemapMd]).toEqual(["generate", false]);
    expect(rewrites(noMd)).not.toContain("/sitemap.md");
    expect(buildRobotsTxt(noMd)).toContain(`Sitemap: ${SITE}/sitemap.xml`);
    expect(buildRobotsTxt(noMd)).not.toContain("sitemap.md");
  });

  it("rejects a bad sitemap value", () => {
    expect(() => resolveOptions({ siteUrl: SITE, sitemap: "yes" as never })).toThrow(/sitemap must be/);
  });
});

describe("internal route markers", () => {
  it("serves generated resources at /agent-ready/.resource/<kind> and 404s unknown kinds", async () => {
    const { GET } = await import("../../src/next/markdown-route.js");
    const { CONFIG_ENV } = await import("../../src/next/types.js");
    const prev = process.env[CONFIG_ENV];
    process.env[CONFIG_ENV] = JSON.stringify(resolveOptions({ siteUrl: SITE, robots: {}, contentSignals: { search: true }, apiCatalog: false }));
    try {
      const robots = await GET(new Request(`${SITE}/robots.txt`), { params: { path: [".resource", "robots"] } });
      expect(robots.status).toBe(200);
      expect(robots.headers.get("content-type")).toContain("text/plain");
      expect(await robots.text()).toContain("Content-Signal: search=yes");

      const skills = await GET(new Request(`${SITE}/x`), { params: { path: [".resource", "skills"] } });
      expect(skills.headers.get("content-type")).toBe("application/json");
      expect((await skills.json()).$schema).toBe(AGENT_SKILLS_SCHEMA);

      const off = await GET(new Request(`${SITE}/x`), { params: { path: [".resource", "api-catalog"] } });
      expect(off.status).toBe(404);
      const bad = await GET(new Request(`${SITE}/x`), { params: { path: [".resource", "etc-passwd"] } });
      expect(bad.status).toBe(404);
      const extra = await GET(new Request(`${SITE}/x`), { params: { path: [".resource", "robots", "x"] } });
      expect(extra.status).toBe(404);
    } finally {
      if (prev === undefined) delete process.env[CONFIG_ENV];
      else process.env[CONFIG_ENV] = prev;
    }
  });
});
