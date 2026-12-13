import { readFileSync } from "node:fs";

export function fixture(name: string): string {
  return readFileSync(new URL(`../fixtures/${name}`, import.meta.url), "utf8");
}

/**
 * Minimal YAML frontmatter reader for our output: every value must be a double-quoted scalar on one line.
 * Our quoting is the JSON-compatible subset of YAML double-quoted strings, so JSON.parse decodes it exactly.
 */
export function parseFrontmatter(markdown: string): { data: Record<string, string>; body: string } {
  const match = /^---\n([\s\S]*?)\n---\n/.exec(markdown);
  if (!match) throw new Error("no frontmatter");
  const data: Record<string, string> = {};
  for (const line of match[1]!.split("\n")) {
    const m = /^([a-z]+): ("(?:[^"\\]|\\.)*")$/.exec(line);
    if (!m) throw new Error(`invalid frontmatter line: ${JSON.stringify(line)}`);
    data[m[1]!] = JSON.parse(m[2]!) as string;
  }
  // A blank line separates the frontmatter from the content.
  return { data, body: markdown.slice(match[0].length).replace(/^\n/, "") };
}

/** Links and images in a markdown string: [text](url) / ![alt](url). */
export function markdownUrls(markdown: string): string[] {
  return [...markdown.matchAll(/!?\[(?:[^\]\\]|\\.)*\]\(([^)\s]+)/g)].map((m) => m[1]!);
}
