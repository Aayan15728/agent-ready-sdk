/**
 * Scoring for `agent-ready check`.
 *
 * Weights (sum = 100). The score is the share of points earned over the checks that actually ran:
 * skipped checks (e.g. no Playwright) are removed from the denominator, so a missing optional tool never
 * lowers the score. The checks follow what agents actually do and what public scanners (Cloudflare's
 * isitagentready.com, agent-readiness-cli) test.
 *
 *   markdown-accept   18  Markdown via `Accept: text/markdown` (content negotiation is what agents use first)
 *   llms-txt          14  /llms.txt exists, starts with an H1, links to pages
 *   markdown-suffix    9  Markdown via the `.md` URL suffix (`/` → `/index.md`)
 *   robots             9  robots.txt does not block AI crawlers/agents (proportional to bots allowed)
 *   sitemap            8  A valid sitemap.xml (or sitemap.md), referenced from robots.txt, whose URLs load
 *   json-ld            7  JSON-LD structured data in the raw HTML
 *   ssr-ratio          7  Content is server-rendered (raw HTML text vs. browser-rendered text >= 50%)
 *   mcp                6  MCP server card at /.well-known/mcp/server-card.json and an endpoint that answers `initialize`
 *   markdown-headers   5  The markdown response sends `Vary: Accept` and a canonical Link (safe caching, no duplicate content)
 *   content-signal     5  A Content-Signal (contentsignals.org) in robots.txt or a response header states AI usage terms
 *   not-found          4  Unknown URLs return a real 404 (soft 404s feed agents junk pages)
 *   agent-skills       4  Agent Skills discovery index at /.well-known/agent-skills/index.json
 *   markdown-link      4  Markdown version is discoverable (Link header or <link rel=alternate type=text/markdown>)
 */
export type CheckId =
  | "markdown-accept"
  | "markdown-suffix"
  | "llms-txt"
  | "robots"
  | "json-ld"
  | "markdown-link"
  | "ssr-ratio"
  | "markdown-headers"
  | "content-signal"
  | "sitemap"
  | "not-found"
  | "agent-skills"
  | "mcp";

export const WEIGHTS: Record<CheckId, number> = {
  "markdown-accept": 18,
  "llms-txt": 14,
  "markdown-suffix": 9,
  robots: 9,
  sitemap: 8,
  "json-ld": 7,
  "ssr-ratio": 7,
  mcp: 6,
  "markdown-headers": 5,
  "content-signal": 5,
  "not-found": 4,
  "agent-skills": 4,
  "markdown-link": 4,
};

export const LABELS: Record<CheckId, string> = {
  "markdown-accept": "Markdown via Accept header",
  "markdown-suffix": "Markdown via .md URL",
  "llms-txt": "/llms.txt",
  robots: "robots.txt allows AI bots",
  "json-ld": "JSON-LD structured data",
  "markdown-link": "Markdown alternate link",
  "ssr-ratio": "Server-rendered content",
  "markdown-headers": "Markdown cache/canonical headers",
  "content-signal": "Content-Signal (AI usage terms)",
  sitemap: "Sitemap",
  "not-found": "Real 404 for unknown URLs",
  "agent-skills": "Agent Skills discovery",
  mcp: "MCP server",
};

/** Check order in reports. */
export const CHECK_ORDER: CheckId[] = [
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
  "mcp",
];

/** pass: full points. warn: partial points. fail: zero points. skip: not scored. */
export type CheckStatus = "pass" | "warn" | "fail" | "skip";

export interface CheckResult {
  id: CheckId;
  label: string;
  status: CheckStatus;
  weight: number;
  /** Points earned (0..weight); 0 for skipped checks. */
  points: number;
  /** One-line explanation of the result. */
  detail: string;
  /** One-line hint on how to earn the lost points. */
  fix?: string;
  /** Set on checks that lost points: why it matters to agents. */
  why?: string;
  /** Files (in the checked project, when --cwd is one) where the fix goes. */
  where?: string[];
  /** How to fix it, often with a snippet. */
  how?: string;
  /** Rough time to fix by hand. */
  effort?: string;
  /** `npx @aayan91/agent-ready init` fixes it. */
  autoFix?: boolean;
  data?: Record<string, unknown>;
}

/** Build a result; `fraction` (0..1) of the weight is earned. Status is derived unless skipped. */
export function result(
  id: CheckId,
  fraction: number | "skip",
  detail: string,
  extra: { fix?: string; data?: Record<string, unknown>; status?: CheckStatus } = {},
): CheckResult {
  const weight = WEIGHTS[id];
  if (fraction === "skip") {
    return { id, label: LABELS[id], status: "skip", weight, points: 0, detail, data: extra.data };
  }
  const f = Math.min(1, Math.max(0, fraction));
  const points = Math.round(weight * f);
  const status: CheckStatus = extra.status ?? (points >= weight ? "pass" : points > 0 ? "warn" : "fail");
  const out: CheckResult = { id, label: LABELS[id], status, weight, points, detail };
  if (points < weight && extra.fix) out.fix = extra.fix;
  if (extra.data) out.data = extra.data;
  return out;
}

export interface Score {
  /** 0..100 */
  score: number;
  earned: number;
  possible: number;
}

export function computeScore(checks: CheckResult[]): Score {
  let earned = 0;
  let possible = 0;
  for (const c of checks) {
    if (c.status === "skip") continue;
    earned += c.points;
    possible += c.weight;
  }
  const score = possible === 0 ? 0 : Math.round((100 * earned) / possible);
  return { score, earned, possible };
}
