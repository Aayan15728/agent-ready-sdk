function toSegments(path: string): string[] {
  let p = path.trim();
  if (/^[a-z][a-z\d+.-]*:\/\//i.test(p)) {
    try {
      p = new URL(p).pathname;
    } catch {
      /* keep as is */
    }
  }
  p = p.replace(/[?#].*$/, "");
  return p.split("/").filter(Boolean);
}

const segmentRegexCache = new Map<string, RegExp>();

function segmentMatches(pattern: string, segment: string): boolean {
  if (pattern === "*") return segment.length > 0;
  if (!pattern.includes("*")) return pattern === segment;
  let re = segmentRegexCache.get(pattern);
  if (!re) {
    const source = pattern
      .split("*")
      .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
      .join("[^/]*");
    re = new RegExp(`^${source}$`);
    segmentRegexCache.set(pattern, re);
  }
  return re.test(segment);
}

function matchSegments(pattern: string[], pi: number, path: string[], si: number): boolean {
  while (pi < pattern.length) {
    const p = pattern[pi]!;
    if (p === "**") {
      // Collapse consecutive "**".
      while (pattern[pi + 1] === "**") pi++;
      if (pi === pattern.length - 1) return true;
      for (let k = si; k <= path.length; k++) {
        if (matchSegments(pattern, pi + 1, path, k)) return true;
      }
      return false;
    }
    if (si >= path.length || !segmentMatches(p, path[si]!)) return false;
    pi++;
    si++;
  }
  return si === path.length;
}

/**
 * Glob match a pathname against patterns. `*` matches exactly one path segment (or part of one, e.g. `*.json`),
 * `**` matches any number of segments including zero. Leading/trailing slashes are ignored, so `/docs/` matches
 * `/docs` and `/dashboard/**` matches `/dashboard` and `/dashboard/a/b`.
 */
export function matchesAny(pathname: string, patterns: string[]): boolean {
  if (!patterns || patterns.length === 0) return false;
  const path = toSegments(pathname ?? "");
  return patterns.some((pattern) => typeof pattern === "string" && matchSegments(toSegments(pattern), 0, path, 0));
}
