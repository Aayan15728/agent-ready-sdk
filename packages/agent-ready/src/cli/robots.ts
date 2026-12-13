/**
 * robots.txt parsing per RFC 9309: user-agent groups, longest-match allow/disallow, `*` and `$` wildcards.
 */

/** AI crawlers/agents whose access `check` reports on. */
export const AI_BOTS = [
  "GPTBot",
  "OAI-SearchBot",
  "ChatGPT-User",
  "ClaudeBot",
  "Claude-SearchBot",
  "PerplexityBot",
  "Google-Extended",
] as const;

export interface RobotsRule {
  allow: boolean;
  pattern: string;
}

export interface RobotsGroup {
  /** Lower-cased user-agent product tokens of this group. */
  agents: string[];
  rules: RobotsRule[];
}

export interface RobotsTxt {
  groups: RobotsGroup[];
  sitemaps: string[];
}

export function parseRobotsTxt(text: string): RobotsTxt {
  const groups: RobotsGroup[] = [];
  const sitemaps: string[] = [];
  let current: RobotsGroup | null = null;
  // A group's user-agent lines are consecutive; a user-agent line after a rule starts a new group.
  let lastWasAgent = false;

  for (const rawLine of text.replace(/^﻿/, "").split(/\r\n|\r|\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) continue;
    const colon = line.indexOf(":");
    if (colon === -1) continue;
    const key = line.slice(0, colon).trim().toLowerCase().replace(/[\s_]/g, "-");
    const value = line.slice(colon + 1).trim();

    if (key === "user-agent") {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      // Product token only: "GPTBot/1.1" → "gptbot".
      const token = value.split("/")[0]!.trim().toLowerCase();
      if (token) current.agents.push(token);
      lastWasAgent = true;
      continue;
    }
    if (key === "sitemap") {
      if (value) sitemaps.push(value);
      continue;
    }
    if (key === "allow" || key === "disallow") {
      lastWasAgent = false;
      if (!current) continue; // rules before any user-agent are ignored
      // An empty Disallow means "allow everything"; an empty Allow is meaningless.
      if (value === "") continue;
      current.rules.push({ allow: key === "allow", pattern: value });
      continue;
    }
    // Other directives (crawl-delay, host, ...) belong to the group but don't affect matching.
    if (current) lastWasAgent = false;
  }
  return { groups, sitemaps };
}

/** Rules that apply to a user-agent token: all groups naming it exactly, else the `*` groups. */
export function rulesFor(robots: RobotsTxt, userAgent: string): { rules: RobotsRule[]; matched: "exact" | "wildcard" | "none" } {
  const token = userAgent.toLowerCase();
  const exact = robots.groups.filter((g) => g.agents.includes(token));
  if (exact.length > 0) return { rules: exact.flatMap((g) => g.rules), matched: "exact" };
  const star = robots.groups.filter((g) => g.agents.includes("*"));
  if (star.length > 0) return { rules: star.flatMap((g) => g.rules), matched: "wildcard" };
  return { rules: [], matched: "none" };
}

function patternToRegExp(pattern: string): RegExp {
  const anchored = pattern.endsWith("$");
  const body = anchored ? pattern.slice(0, -1) : pattern;
  const escaped = body
    .split("*")
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${escaped}${anchored ? "$" : ""}`);
}

function normalizePath(path: string): string {
  try {
    // Compare in percent-encoded form, as RFC 9309 suggests.
    return encodeURI(decodeURI(path));
  } catch {
    return path;
  }
}

/** Whether `path` (path + optional query) may be fetched by `userAgent`. Longest match wins; ties go to allow. */
export function isAllowed(robots: RobotsTxt, userAgent: string, path: string): boolean {
  const { rules } = rulesFor(robots, userAgent);
  const target = normalizePath(path || "/");
  let best: RobotsRule | null = null;
  let bestLen = -1;
  for (const rule of rules) {
    if (!patternToRegExp(normalizePath(rule.pattern)).test(target)) continue;
    const len = rule.pattern.length;
    if (len > bestLen || (len === bestLen && rule.allow && best && !best.allow)) {
      best = rule;
      bestLen = len;
    }
  }
  return best ? best.allow : true;
}

export interface BotAccess {
  bot: string;
  allowed: boolean;
  /** Whether the bot's rules came from its own group or from `*`. */
  via: "exact" | "wildcard" | "none";
}

/** Access report for the AI bots on a given path. */
export function checkAiBots(robots: RobotsTxt, path: string, bots: readonly string[] = AI_BOTS): BotAccess[] {
  return bots.map((bot) => ({
    bot,
    allowed: isAllowed(robots, bot, path),
    via: rulesFor(robots, bot).matched,
  }));
}
