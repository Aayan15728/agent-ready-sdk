import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { lostChecks, type CheckReport } from "./check.js";
import type { CheckId, CheckStatus } from "./score.js";

/**
 * `check --report` writes the audit to a folder (default .agent-ready/) so it can be committed,
 * read by a coding agent, or diffed in CI:
 *
 *   report.md    the full audit: score, every check, and what/why/where/how for each fix
 *   scores.json  machine-readable (schema_version 1); the next run compares against it
 *   badge.svg    a README badge with the score
 */

export const SCHEMA_VERSION = 1;

export interface Scores {
  schema_version: number;
  tool: "agent-ready";
  version: string;
  url: string;
  generated_at: string;
  score: number;
  checks: { id: CheckId; status: CheckStatus; points: number; weight: number; detail: string }[];
}

export interface Comparison {
  previous: number;
  current: number;
  fixed: string[];
  regressed: string[];
}

export function toScores(report: CheckReport, now = new Date()): Scores {
  return {
    schema_version: SCHEMA_VERSION,
    tool: "agent-ready",
    version: report.version,
    url: report.finalUrl,
    generated_at: now.toISOString(),
    score: report.score,
    checks: report.checks.map(({ id, status, points, weight, detail }) => ({ id, status, points, weight, detail })),
  };
}

export function compare(prev: Scores, report: CheckReport): Comparison {
  const before = new Map(prev.checks.map((c) => [c.id, c]));
  const fixed: string[] = [];
  const regressed: string[] = [];
  for (const ch of report.checks) {
    const old = before.get(ch.id);
    if (!old || ch.status === "skip" || old.status === "skip") continue;
    // Compare as fractions: weights can change between versions.
    const was = old.weight ? old.points / old.weight : 0;
    const now = ch.weight ? ch.points / ch.weight : 0;
    if (now > was + 1e-9) fixed.push(ch.label);
    else if (now < was - 1e-9) regressed.push(ch.label);
  }
  return { previous: prev.score, current: report.score, fixed, regressed };
}

export function readPrevious(dir: string): Scores | null {
  try {
    const json = JSON.parse(readFileSync(join(dir, "scores.json"), "utf8")) as Scores;
    return json && json.tool === "agent-ready" && typeof json.score === "number" && Array.isArray(json.checks) ? json : null;
  } catch {
    return null;
  }
}

export function badgeSvg(score: number): string {
  const color = score >= 90 ? "#2ea44f" : score >= 70 ? "#97ca00" : score >= 50 ? "#dfb317" : "#e05d44";
  const label = "agent-ready";
  const value = `${score}/100`;
  const lw = 78;
  const vw = 50;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${lw + vw}" height="20" role="img" aria-label="${label}: ${value}">
<title>${label}: ${value}</title>
<linearGradient id="s" x2="0" y2="100%"><stop offset="0" stop-color="#bbb" stop-opacity=".1"/><stop offset="1" stop-opacity=".1"/></linearGradient>
<clipPath id="r"><rect width="${lw + vw}" height="20" rx="3" fill="#fff"/></clipPath>
<g clip-path="url(#r)"><rect width="${lw}" height="20" fill="#555"/><rect x="${lw}" width="${vw}" height="20" fill="${color}"/><rect width="${lw + vw}" height="20" fill="url(#s)"/></g>
<g fill="#fff" text-anchor="middle" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" font-size="11">
<text x="${lw / 2}" y="14">${label}</text><text x="${lw + vw / 2}" y="14">${value}</text>
</g>
</svg>
`;
}

const ICON: Record<CheckStatus, string> = { pass: "✅", warn: "⚠️", fail: "❌", skip: "➖" };

export function reportMarkdown(report: CheckReport, comparison: Comparison | null, now = new Date()): string {
  const lines: string[] = [];
  lines.push(`# Agent readiness: ${report.score}/100`);
  lines.push("");
  lines.push(`> ${report.finalUrl} · checked ${now.toISOString().slice(0, 10)} with agent-ready ${report.version}`);
  if (comparison) {
    const d = comparison.current - comparison.previous;
    lines.push(`> Since the last report: ${comparison.previous} → ${comparison.current} (${d >= 0 ? "+" : ""}${d})`);
    if (comparison.fixed.length) lines.push(`> Improved: ${comparison.fixed.join(", ")}`);
    if (comparison.regressed.length) lines.push(`> Got worse: ${comparison.regressed.join(", ")}`);
  }
  lines.push("");
  lines.push("| | Check | Points | Result |");
  lines.push("|---|---|---|---|");
  for (const ch of report.checks) {
    const pts = ch.status === "skip" ? `–/${ch.weight}` : `${ch.points}/${ch.weight}`;
    lines.push(`| ${ICON[ch.status]} | ${ch.label} | ${pts} | ${ch.detail.replace(/\|/g, "\\|")} |`);
  }
  const lost = lostChecks(report);
  if (lost.length) {
    lines.push("");
    lines.push("## Fix first");
    const auto = lost.filter((ch) => ch.autoFix);
    if (auto.length > 1) {
      lines.push("");
      lines.push(`\`npx @aayan91/agent-ready init\` fixes ${auto.length} of these in one step: ${auto.map((a) => a.label).join(", ")}.`);
    }
    lost.forEach((ch, i) => {
      lines.push("");
      lines.push(`### ${i + 1}. ${ch.label} (+${ch.weight - ch.points} points)`);
      lines.push("");
      lines.push(`- **What:** ${ch.detail}`);
      if (ch.why) lines.push(`- **Why:** ${ch.why}`);
      if (ch.where?.length) lines.push(`- **Where:** ${ch.where.map((w) => (w.includes(" ") ? w : `\`${w}\``)).join(", ")}`);
      if (ch.effort || ch.autoFix) lines.push(`- **Effort:** ${[ch.effort ? `~${ch.effort}` : "", ch.autoFix ? "fixed by `npx @aayan91/agent-ready init`" : ""].filter(Boolean).join(", ")}`);
      const how = ch.how ?? ch.fix;
      if (how) {
        const [head, ...rest] = how.split("\n");
        lines.push(`- **How:** ${head}`);
        if (rest.length) {
          lines.push("");
          lines.push("```");
          lines.push(...rest);
          lines.push("```");
        }
      }
    });
  } else {
    lines.push("");
    lines.push("Nothing to fix. 🎉");
  }
  lines.push("");
  return lines.join("\n");
}

/** Writes report.md, scores.json and badge.svg to `dir`, comparing with the scores.json already there. */
export function writeReport(dir: string, report: CheckReport, now = new Date()): { comparison: Comparison | null; files: string[] } {
  const previous = readPrevious(dir);
  const comparison = previous ? compare(previous, report) : null;
  mkdirSync(dir, { recursive: true });
  const files = [join(dir, "report.md"), join(dir, "scores.json"), join(dir, "badge.svg")];
  writeFileSync(files[0]!, reportMarkdown(report, comparison, now));
  writeFileSync(files[1]!, JSON.stringify(toScores(report, now), null, 2) + "\n");
  writeFileSync(files[2]!, badgeSvg(report.score));
  return { comparison, files };
}
