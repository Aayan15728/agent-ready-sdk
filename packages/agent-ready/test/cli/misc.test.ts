import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { unifiedDiff } from "../../src/cli/diff.js";
import {
  findJsonLd,
  findMarkdownLinkHeader,
  findMarkdownLinkTag,
  looksLikeMarkdown,
  visibleTextFromHtml,
} from "../../src/cli/html.js";
import { createColors, shouldUseColor, stripAnsi } from "../../src/cli/io.js";
import { HELP, main } from "../../src/cli/main.js";
import { findExpressionEnd, maskCode, wrapNextConfig } from "../../src/cli/next-config.js";
import { readVersion } from "../../src/cli/version.js";
import { createTestIo } from "./helpers.js";

describe("--help / --version", () => {
  it("prints help", async () => {
    const io = createTestIo();
    expect(await main(["--help"], { io })).toBe(0);
    expect(io.stdout).toBe(HELP);
    expect(HELP).toContain("agent-ready init");
    expect(HELP).toContain("agent-ready check <url>");
  });

  it("prints the version from package.json", async () => {
    const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as { version: string };
    const io = createTestIo();
    expect(await main(["--version"], { io })).toBe(0);
    expect(io.stdout).toBe(`${pkg.version}\n`);
    expect(readVersion()).toBe(pkg.version);
  });

  it("no command prints help and exits 2", async () => {
    const io = createTestIo();
    expect(await main([], { io })).toBe(2);
    expect(io.stdout).toContain("Usage:");
  });
});

describe("colors", () => {
  it("respects NO_COLOR, FORCE_COLOR, TERM=dumb and TTY", () => {
    expect(shouldUseColor({}, true)).toBe(true);
    expect(shouldUseColor({}, false)).toBe(false);
    expect(shouldUseColor({}, undefined)).toBe(false);
    expect(shouldUseColor({ NO_COLOR: "1" }, true)).toBe(false);
    expect(shouldUseColor({ NO_COLOR: "" }, true)).toBe(true);
    expect(shouldUseColor({ FORCE_COLOR: "1" }, false)).toBe(true);
    expect(shouldUseColor({ NO_COLOR: "1", FORCE_COLOR: "1" }, true)).toBe(false);
    expect(shouldUseColor({ TERM: "dumb" }, true)).toBe(false);
  });

  it("disabled colors are identity", () => {
    expect(createColors(false).red("x")).toBe("x");
    expect(stripAnsi(createColors(true).red("x"))).toBe("x");
  });
});

describe("unifiedDiff", () => {
  it("renders a new file", () => {
    expect(unifiedDiff("a.ts", null, "one\ntwo\n")).toBe("--- /dev/null\n+++ b/a.ts\n@@ -0,0 +1,2 @@\n+one\n+two\n");
  });

  it("renders separate hunks with context", () => {
    const before = Array.from({ length: 20 }, (_, i) => `line${i + 1}`).join("\n") + "\n";
    const after = before.replace("line2\n", "line2 changed\n").replace("line18\n", "");
    expect(unifiedDiff("f", before, after)).toBe(
      [
        "--- a/f",
        "+++ b/f",
        "@@ -1,5 +1,5 @@",
        " line1",
        "-line2",
        "+line2 changed",
        " line3",
        " line4",
        " line5",
        "@@ -15,6 +15,5 @@",
        " line15",
        " line16",
        " line17",
        "-line18",
        " line19",
        " line20",
        "",
      ].join("\n"),
    );
  });

  it("returns empty string when unchanged", () => {
    expect(unifiedDiff("f", "a\n", "a\n")).toBe("");
  });
});

describe("next.config scanner", () => {
  it("masks strings, comments and regexes", () => {
    const src = `const a = "x;}"; // }\nconst r = /[}]/; /* ; */`;
    const m = maskCode(src);
    expect(m.length).toBe(src.length);
    expect(m).not.toMatch(/x;}|\[}\]/);
  });

  it("finds expression ends across lines", () => {
    const src = "export default nextConfig\nconsole.log(1)\n";
    const start = "export default ".length;
    expect(src.slice(start, findExpressionEnd(maskCode(src), start))).toBe("nextConfig");
    const chained = "export default compose(a)\n  .with(b)\n\nfoo()";
    expect(chained.slice(start, findExpressionEnd(maskCode(chained), start))).toBe("compose(a)\n  .with(b)");
  });

  it("ignores `export default` inside comments and strings", () => {
    const src = `// export default nope\nconst s = "module.exports = x";\nexport default { a: 1 };\n`;
    const r = wrapNextConfig(src, { siteUrl: "https://a.com" });
    expect(r.status).toBe("wrapped");
    if (r.status === "wrapped") {
      expect(r.code).toContain("// export default nope");
      expect(r.code).toContain(`export default withAgent({ a: 1 }, {`);
    }
  });

  it("detects already wrapped configs, but not mentions in comments", () => {
    expect(wrapNextConfig("export default withAgent(x, {})", {}).status).toBe("already");
    expect(wrapNextConfig("// withAgent(x)\nexport default x", {}).status).toBe("wrapped");
  });

  it("reports unsupported shapes", () => {
    expect(wrapNextConfig("const x = {};\nexport { x as default };", {})).toMatchObject({ status: "unsupported" });
    expect(wrapNextConfig("export default async (phase) => ({})", {})).toMatchObject({ status: "unsupported" });
    expect(wrapNextConfig("const c = {}", {})).toMatchObject({ status: "unsupported" });
  });
});

describe("html helpers", () => {
  it("extracts visible text without scripts/styles", () => {
    const html = `<html><head><title>T</title><style>.a{}</style></head><body><p>Hello&nbsp;<b>world</b> &amp; you</p><script>var x = "hidden";</script><!-- c --></body></html>`;
    expect(visibleTextFromHtml(html)).toBe("Hello world & you");
  });

  it("finds JSON-LD", () => {
    const html = `<script type="application/ld+json">{"@graph":[{"@type":"Organization"},{"@type":["WebPage","FAQPage"]}]}</script><script type='application/ld+json'>{bad</script>`;
    expect(findJsonLd(html)).toEqual({ count: 2, valid: 1, types: ["Organization", "WebPage", "FAQPage"] });
  });

  it("finds markdown alternate links", () => {
    expect(findMarkdownLinkTag(`<link type="text/markdown" href="/a.md" rel="alternate">`)).toBe("/a.md");
    expect(findMarkdownLinkTag(`<link rel="alternate" type="application/rss+xml" href="/rss">`)).toBeUndefined();
    expect(findMarkdownLinkHeader(`</style.css>; rel=preload, </a.md>; rel="alternate"; type="text/markdown"`)).toBe("/a.md");
    expect(findMarkdownLinkHeader(null)).toBeUndefined();
  });

  it("tells markdown from HTML", () => {
    expect(looksLikeMarkdown("# Title\n\nSome [link](/x).\n")).toBe(true);
    expect(looksLikeMarkdown("<!doctype html><html><body># no</body></html>")).toBe(false);
    expect(looksLikeMarkdown("just plain words")).toBe(false);
  });
});

describe("implementation skill", () => {
  it("the repo copy matches the one the CLI writes", async () => {
    const { readFileSync } = await import("node:fs");
    const { SKILL_MD } = await import("../../src/cli/skill.js");
    // Git on Windows may check the file out with CRLF line endings.
    const repoCopy = readFileSync(new URL("../../../../skills/agent-ready/SKILL.md", import.meta.url), "utf8").replace(/\r\n/g, "\n");
    expect(repoCopy).toBe(SKILL_MD);
    expect(SKILL_MD).toMatch(/^---\nname: agent-ready\ndescription: .+\n---\n/);
  });

  it("`skill --print` writes it to stdout", async () => {
    const { main } = await import("../../src/cli/main.js");
    const { createTestIo } = await import("./helpers.js");
    const io = createTestIo();
    expect(await main(["skill", "--print"], { io })).toBe(0);
    expect(io.stdout).toContain("# Make a site agent-ready");
    expect(io.stdout).toContain("## 1. Measure first");
  });
});
