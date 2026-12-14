import { readFileSync } from "node:fs";

export const FALLBACK_VERSION = "0.1.0";

/**
 * Reads the version from the package's package.json at runtime.
 * Both the source (src/cli/*.ts) and the bundle (dist/cli/index.js) sit two levels below the package root.
 */
export function readVersion(): string {
  try {
    const raw = readFileSync(new URL("../../package.json", import.meta.url), "utf8");
    const pkg = JSON.parse(raw) as { name?: unknown; version?: unknown };
    if ((pkg.name === "@aayan91/agent-ready" || pkg.name === "agent-ready") && typeof pkg.version === "string") return pkg.version;
  } catch {
    // fall through
  }
  return FALLBACK_VERSION;
}

export function userAgent(version = readVersion()): string {
  return `agent-ready-check/${version} (+https://github.com/Aayan15728/agent-ready-sdk)`;
}
