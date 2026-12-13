import { describe, expect, it } from "vitest";
import { htmlToMarkdown } from "../../src";
import { yamlString } from "../../src/core/markdown";
import { fixture, markdownUrls, parseFrontmatter } from "./helpers";

function convert(name: string, url: string) {
  return htmlToMarkdown(fixture(name), { url });
}

function expectAllAbsolute(markdown: string) {
  const urls = markdownUrls(markdown);
  expect(urls.length).toBeGreaterThan(0);
  for (const u of urls) expect(u, u).toMatch(/^(https?:\/\/|mailto:)/);
}

describe("htmlToMarkdown: marketing page (nav-heavy, cookie banner)", () => {
  const { markdown, meta } = convert("marketing.html", "https://acme.dev/");
  const { data, body } = parseFrontmatter(markdown);

  it("keeps the hero H1 and main sections", () => {
    expect(body.startsWith("# Ship to production in minutes, not weeks\n")).toBe(true);
    expect(body).toContain("## Everything you need to go live");
    expect(body).toContain("### Instant rollbacks");
    expect(body).toContain("Roll back to any previous version in under a second");
    expect(body).toContain("> We cut our release cycle from two weeks to forty minutes.");
    expect(body).toContain("[Compare plans](https://acme.dev/pricing)");
    expect(body).toContain("![The Acme Cloud dashboard showing a deployment timeline](https://acme.dev/images/hero-dashboard.png)");
  });

  it("removes navigation, footer, cookie banners, forms, scripts and tracking pixels", () => {
    for (const junk of [
      "Skip to content",
      "Solutions",
      "Edge Network",
      "Log in",
      "We use cookies",
      "Accept all",
      "OneTrust",
      "Subscribe",
      "Get product updates",
      "Privacy policy",
      "All rights reserved",
      "dataLayer",
      "facebook.com/tr",
      "collect.gif",
      "googletagmanager",
      "<svg",
      "<",
    ]) {
      expect(body, junk).not.toContain(junk);
    }
  });

  it("writes valid frontmatter from og:title, meta description and canonical", () => {
    expect(data).toEqual({
      title: "Acme Cloud: Ship to production in minutes",
      description:
        "Acme Cloud is the platform for teams who want to deploy, scale and observe their apps without the YAML.",
      url: "https://acme.dev/",
    });
    expect(meta).toMatchObject({ canonical: "https://acme.dev/", lang: "en-US" });
  });

  it("makes every link and image absolute", () => expectAllAbsolute(body));

  it("never leaves 3+ consecutive blank lines or empty links", () => {
    expect(markdown).not.toMatch(/\n{3,}/);
    expect(markdown).not.toMatch(/(^|[^!])\[\s*\]\(/);
  });
});

describe("htmlToMarkdown: docs page (code blocks + tables)", () => {
  const { markdown } = convert("docs.html", "https://docs.acme.dev/reference/config");
  const { data, body } = parseFrontmatter(markdown);

  it("keeps the H1 without its permalink glyph", () => {
    expect(body.startsWith("# Configuration reference\n")).toBe(true);
    expect(body).not.toContain("¶");
    expect(body).not.toMatch(/\[#\]/);
  });

  it("preserves tables as GFM, with escaped pipes and absolute links", () => {
    expect(body).toContain("| Option | Type | Default | Description |\n| --- | --- | :---: | --- |");
    expect(body).toContain('| `cache` | `"auto" \\| "off"` | "auto" | Build cache behaviour. |');
    expect(body).toContain("[regions](https://docs.acme.dev/reference/regions)");
    expect(body).toContain("| ~~Deprecated.~~ Use the v3 runtime. |");
  });

  it("turns a header-less table into GFM using its first row as header", () => {
    expect(body).toContain("| Max bundle size | 50 MB |\n| --- | --- |\n| Max regions | 18 |\n| Build timeout | 45 minutes |");
    expect(body).not.toContain("<table");
  });

  it("emits fenced code blocks with the language from class=language-x", () => {
    expect(body).toContain("```bash\nnpm install --save-dev acme\nnpx acme init\n```");
    expect(body).toContain('```ts\nimport { defineConfig } from "acme";\n\nexport default defineConfig({\n  install: {');
    expect(body.match(/```ts\n/g)).toHaveLength(8);
    // syntax-highlighting spans are flattened, copy buttons dropped
    expect(body).not.toContain("token");
    expect(body).not.toMatch(/^Copy$/m);
  });

  it("keeps all content sections and drops sidebars, search, TOC and footer", () => {
    for (const h of ["## Options at a glance", "### Limits", "## Installation", "## Domains"]) expect(body).toContain(h);
    for (const junk of ["Getting started", "Search docs", "On this page", "Edit this page", "Was this page helpful", "__NEXT_DATA__"]) {
      expect(body, junk).not.toContain(junk);
    }
    expect(body).toContain("- `enabled`: turn domains on or off.");
  });

  it("uses the canonical URL in frontmatter", () => {
    expect(data.url).toBe("https://docs.acme.dev/reference/config");
    expect(data.title).toBe("Configuration reference | Acme Docs");
  });
});

describe("htmlToMarkdown: blog post (images + relative links)", () => {
  const { markdown } = convert("blog.html", "https://acme.dev/blog/cold-starts");
  const { data, body } = parseFrontmatter(markdown);

  it("keeps the H1 and the article body", () => {
    expect(body.startsWith("# How we cut our cold starts by 80%\n")).toBe(true);
    expect(body).toContain("## Snapshotting the heap");
    expect(body).toContain("## Results");
    expect(body).toContain("- Bursty functions get a warm pool sized from the last 24 hours.");
    expect(body).toContain("> Snapshots turned out to be the single most effective change");
    expect(body).toContain("~~complete rewrite~~ careful refactor");
  });

  it("resolves relative, root-relative, hash and protocol-relative links against the page URL", () => {
    expect(body).toContain("[public roadmap](https://acme.dev/roadmap)");
    expect(body).toContain("[runtime docs](https://acme.dev/docs/runtime)");
    expect(body).toContain("[results](https://acme.dev/blog/cold-starts#results)");
    expect(body).toContain("[GitHub](https://github.com/acme/prewarm)");
    expect(body).toContain("[email the team](mailto:eng@acme.dev)");
    expectAllAbsolute(body);
  });

  it("resolves images, including lazy-loaded (data-src) and <picture> ones", () => {
    expect(body).toContain("![Chart: p50 cold start dropped from 250ms to 48ms](https://acme.dev/blog/images/cold-start-chart.png)");
    expect(body).toContain("![Diagram of the snapshot pipeline](https://acme.dev/blog/images/snapshot-diagram.png)");
    expect(body).toContain("![Pre-warming hit rate over a week](https://acme.dev/blog/images/prewarm.png)");
    expect(body).toContain("[![Join the discussion](https://acme.dev/blog/images/comment-icon.png)](https://acme.dev/blog/cold-starts#comments)");
    expect(body).not.toContain("data:image");
    expect(body).not.toContain("pixel.gif");
  });

  it("drops site chrome, related posts, popups and the comment form", () => {
    for (const junk of ["All posts", "RSS", "Related posts", "Inside our edge network", "Subscribe to the newsletter", "Post comment", "Privacy"]) {
      expect(body, junk).not.toContain(junk);
    }
  });

  it("frontmatter prefers og:title and the canonical URL", () => {
    expect(data).toEqual({
      title: "How we cut our cold starts by 80%",
      description: "A deep dive into how we rebuilt our function runtime to start in under 50ms.",
      url: "https://acme.dev/blog/cold-starts",
    });
  });
});

describe("htmlToMarkdown: page with almost no text", () => {
  const { markdown, meta } = convert("sparse.html", "https://example.fr/");
  const { data, body } = parseFrontmatter(markdown);

  it("falls back to the body and keeps the little content there is", () => {
    expect(body).toBe(
      "# Coming soon\n\nWe are putting the finishing touches on something new. [Get in touch](https://example.fr/contact).\n",
    );
  });

  it("uses the page URL when there is no canonical", () => {
    expect(meta.canonical).toBeUndefined();
    expect(data.url).toBe("https://example.fr/");
    expect(meta.lang).toBe("fr");
  });
});

describe("htmlToMarkdown: malformed HTML", () => {
  const { markdown, meta } = convert("malformed.html", "https://example.com/dir/page.html");
  const { data, body } = parseFrontmatter(markdown);

  it("does not throw and keeps the content", () => {
    expect(body).toMatch(/^# Malformed/);
    expect(body).toContain("Tom & Jerry");
    expect(body).toContain("Second paragraph starts without closing the first.");
    expect(body).toContain("Closing text that is long enough");
    expect(body).not.toContain("injected");
    expect(body).not.toContain("document.write");
  });

  it("escapes quotes, colons, hashes, backslashes and newlines in frontmatter", () => {
    expect(data.title).toBe('Weird "page": with colons and a newline');
    expect(data.description).toBe('A description: with "quotes", a colon # hash and a backslash \\ too');
    expect(data.url).toBe("https://example.com/canonical-page");
    expect(meta.canonical).toBe("https://example.com/canonical-page");
  });

  it("does not leak <title> into the body (no <html>/<head> in the source)", () => {
    expect(body).not.toContain("Weird");
  });

  it("resolves relative links against the page URL and removes empty links", () => {
    expect(body).toContain("[a relative page](https://example.com/relative/path)");
    expect(body).toContain("[a sibling file](https://example.com/dir/other.html)");
    expect(body).toContain("- Item two with an empty href");
    expect(body).toContain("- Item three after an empty link");
    expect(body).not.toContain("/nothing");
    expect(body).not.toMatch(/\[[^\]]*\]\(\)/);
  });

  it("repairs the unclosed table into GFM", () => {
    expect(body).toContain("| Name | Value |\n| --- | --- |\n| alpha | 1 |\n| beta \\| gamma | 2 |");
  });
});

describe("htmlToMarkdown: options and edge cases", () => {
  const url = "https://site.test/docs/page";
  const long = "<p>" + "Plenty of meaningful article text goes here. ".repeat(12) + "</p>";

  it("omits frontmatter when frontmatter: false", () => {
    const { markdown } = htmlToMarkdown(`<html><head><title>T</title></head><body><h1>Hello</h1>${long}</body></html>`, {
      url,
      frontmatter: false,
    });
    expect(markdown.startsWith("# Hello\n\n")).toBe(true);
    expect(markdown).not.toContain("---\n");
  });

  it("quotes YAML-special characters in frontmatter", () => {
    const title = 'a: "b" \\c #e \'f\' - [g] {h} &amp; *x | >y';
    const html = `<html><head><title>x</title><meta property="og:title" content="${title.replace(/"/g, "&quot;")}"></head><body><h1>x</h1></body></html>`;
    const { markdown } = htmlToMarkdown(html, { url });
    expect(markdown.split("\n")[1]).toBe('title: "a: \\"b\\" \\\\c #e \'f\' - [g] {h} & *x | >y"');
    expect(parseFrontmatter(markdown).data.title).toBe(title.replace("&amp;", "&"));
  });

  it("yamlString escapes control characters and unicode line separators", () => {
    const raw = "line1\nline2\r\t\u0000\u0085\u2028\u2029\ufeff\"\\ok ✓ 😀";
    const quoted = yamlString(raw);
    expect(quoted).toBe('"line1\\nline2\\r\\t\\u0000\\u0085\\u2028\\u2029\\ufeff\\"\\\\ok ✓ 😀"');
    expect(quoted).not.toMatch(/[\u0000-\u001f\u2028\u2029]/);
    expect(JSON.parse(quoted)).toBe(raw);
  });

  it("adds an H1 from the title when the page has none", () => {
    const { markdown } = htmlToMarkdown(`<html><head><title>Only a title</title></head><body>${long}</body></html>`, {
      url,
      frontmatter: false,
    });
    expect(markdown.startsWith("# Only a title\n\n")).toBe(true);
  });

  it("restores the H1 when Readability demotes or drops it", () => {
    const html = `<html><head><title>Guide</title></head><body><nav><a href="/">Home</a></nav><article><h1>Guide</h1>${long}<h2>Next</h2>${long}</article></body></html>`;
    const { markdown } = htmlToMarkdown(html, { url, frontmatter: false });
    expect(markdown.match(/^# Guide$/gm)).toHaveLength(1);
    expect(markdown).toContain("## Next");
  });

  it("respects <base href> for relative URLs", () => {
    const html = `<html><head><base href="https://cdn.site.test/assets/"></head><body><main><h1>x</h1><p><a href="file.pdf">PDF</a> <img src="img.png" alt="i"></p></main></body></html>`;
    const { markdown } = htmlToMarkdown(html, { url, frontmatter: false });
    expect(markdown).toContain("[PDF](https://cdn.site.test/assets/file.pdf)");
    expect(markdown).toContain("![i](https://cdn.site.test/assets/img.png)");
  });

  it("uses a longer fence when the code contains ``` and reads language from several conventions", () => {
    const html = `<html><body><main><h1>x</h1>
      <pre><code class="language-md">\`\`\`js\nconsole.log(1)\n\`\`\`</code></pre>
      <div class="highlight highlight-source-python"><pre>print("hi")</pre></div>
      <pre data-language="rust"><code>fn main() {}</code></pre>
      <pre class="lang-go"><code>package main<br>func main() {}</code></pre>
      <pre><code>no language</code></pre>
    </main></body></html>`;
    const { markdown } = htmlToMarkdown(html, { url, frontmatter: false });
    expect(markdown).toContain("````md\n```js\nconsole.log(1)\n```\n````");
    expect(markdown).toContain('```python\nprint("hi")\n```');
    expect(markdown).toContain("```rust\nfn main() {}\n```");
    expect(markdown).toContain("```go\npackage main\nfunc main() {}\n```");
    expect(markdown).toContain("```\nno language\n```");
  });

  it("keeps blank lines inside code blocks while collapsing them elsewhere", () => {
    const html = `<html><body><main><h1>x</h1><p>a</p><br><br><br><br><p>b</p><pre><code>line1\n\n\n\nline2</code></pre></main></body></html>`;
    const { markdown } = htmlToMarkdown(html, { url, frontmatter: false });
    expect(markdown).toBe("# x\n\na\n\nb\n\n```\nline1\n\n\n\nline2\n```\n");
  });

  it("handles colspan, captions, task lists and nested lists", () => {
    const html = `<html><body><main><h1>x</h1>
      <table><caption>Plans</caption><thead><tr><th>Plan</th><th colspan="2">Limits</th></tr></thead>
      <tbody><tr><td>Free</td><td>1 GB</td><td>1 user</td></tr><tr><td>Pro</td><td>100 GB</td></tr></tbody></table>
      <ul><li><input type="checkbox" checked> done</li><li><input type="checkbox"> todo
        <ul><li>nested</li></ul></li></ul>
      <ol start="3"><li>three</li><li>four</li></ol>
    </main></body></html>`;
    const { markdown } = htmlToMarkdown(html, { url, frontmatter: false });
    expect(markdown).toContain("Plans\n\n| Plan | Limits |  |\n| --- | --- | --- |\n| Free | 1 GB | 1 user |\n| Pro | 100 GB |  |");
    expect(markdown).toContain("- [x] done\n- [ ] todo\n  - nested");
    expect(markdown).toContain("3. three\n4. four");
  });

  it("removes tracking pixels, javascript: links and empty anchors but keeps link text", () => {
    const html = `<html><body><main><h1>x</h1><p>
      <a href="javascript:void(0)">Open chat</a> <a href="#">Top</a> <a href="/x"> </a>
      <img src="https://bat.bing.com/action/0?ti=1" alt=""><img src="/real.png" alt="real" width="640">
      <img src="/spacer.gif" width="1" height="1" alt="">
    </p></main></body></html>`;
    const { markdown } = htmlToMarkdown(html, { url, frontmatter: false });
    expect(markdown).toContain("Open chat Top");
    expect(markdown).not.toContain("javascript:");
    expect(markdown).not.toContain("bing.com");
    expect(markdown).not.toContain("spacer.gif");
    expect(markdown).toContain("![real](https://site.test/real.png)");
    expect(markdown).not.toMatch(/(^|[^!])\[\s*\]/);
  });

  it("unwraps a page-wide <form> (ASP.NET style) instead of deleting the content", () => {
    const html = `<html><body><form id="aspnetForm"><main><h1>Inside form</h1>${long}</main></form></body></html>`;
    const { markdown } = htmlToMarkdown(html, { url, frontmatter: false });
    expect(markdown).toContain("# Inside form");
    expect(markdown).toContain("Plenty of meaningful article text");
  });

  it("copes with empty and non-HTML input", () => {
    expect(htmlToMarkdown("", { url }).markdown).toBe('---\nurl: "https://site.test/docs/page"\n---\n\n\n');
    expect(htmlToMarkdown("just some text", { url, frontmatter: false }).markdown).toBe("just some text\n");
  });
});
