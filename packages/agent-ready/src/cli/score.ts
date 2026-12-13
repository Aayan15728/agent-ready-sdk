/**
 * Scoring for `agent-ready check`.
 *
 * Weights (sum = 100). The score is the share of points earned over the checks that actually ran:
 * skipped checks (e.g. no Playwright) are removed from the denominator, so a missing optional tool never
 * lowers the score.
 *
 *   markdown-accept  25  Markdown via `Accept: text/markdown` (content negotiation is what agents use first)
 *   llms-txt         20  /llms.txt exists, starts with an H1, links to pages
 *   markdown-suffix  15  Markdown via the `.md` URL suffix (`/` → `/index.md`)
 *   robots           15  robots.txt does not block AI crawlers/agents (proportional to bots allowed)
 *   json-ld          10  JSON-LD structured data in the raw HTML
 *   ssr-ratio        10  Content is server-rendered (raw HTML text vs. browser-rendered text >= 50%)
 *   markdown-link     5  Markdown version is discoverable (Link header or <link rel=alternate type=text/markdown>)
 */

export type CheckId =
  | "markdown-accept"
  | "markdown-suffix"
  | "llms-txt"
  | "robots"
  | "json-ld"
  | "markdown-link"
  | "ssr-ratio";

export const WEIGHTS: Record<CheckId, number> = {
  "markdown-accept": 25,
  "llms-txt": 20,
  "markdown-suffix": 15,
  robots: 15,
  "json-ld": 10,
  "ssr-ratio": 10,
  "markdown-link": 5,
};

export const LABELS: Record<CheckId, string> = {
  "markdown-accept": "Markdown via Accept header",
  "markdown-suffix": "Markdown via .md URL",
  "llms-txt": "/llms.txt",
  robots: "robots.txt allows AI bots",
  "json-ld": "JSON-LD structured data",
  "markdown-link": "Markdown alternate link",
  "ssr-ratio": "Server-rendered content",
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
