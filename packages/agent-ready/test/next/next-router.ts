/**
 * Test helper: evaluates rewrites/headers with Next.js's OWN routing code from node_modules/next
 * (load-custom-routes validation, path-to-regexp 6 matcher with the same options as
 * server/lib/router-utils/filesystem.js, matchHas, prepareDestination, compileNonPath), so the rule
 * strings produced by withAgent() are checked the way `next build` / `next start` would use them.
 */
import { createRequire } from "node:module";
import { vi } from "vitest";

const require = createRequire(import.meta.url);
const loadCustomRoutes = require("next/dist/lib/load-custom-routes").default as (config: unknown) => Promise<LoadedRoutes>;
const { getPathMatch } = require("next/dist/shared/lib/router/utils/path-match") as {
  getPathMatch: (source: string, opts: Record<string, unknown>) => (path: string) => Record<string, unknown> | false;
};
const { modifyRouteRegex } = require("next/dist/lib/redirect-status") as { modifyRouteRegex: (r: string) => string };
const { matchHas, prepareDestination, compileNonPath } = require("next/dist/shared/lib/router/utils/prepare-destination") as {
  matchHas: (req: unknown, query: unknown, has?: unknown[], missing?: unknown[]) => Record<string, string> | false;
  prepareDestination: (args: Record<string, unknown>) => { parsedDestination: { pathname: string; query: Record<string, unknown> } };
  compileNonPath: (value: string, params: Record<string, unknown>) => string;
};

interface Route {
  source: string;
  destination?: string;
  has?: unknown[];
  missing?: unknown[];
  headers?: { key: string; value: string }[];
}
export interface LoadedRoutes {
  headers: Route[];
  rewrites: { beforeFiles: Route[]; afterFiles: Route[]; fallback: Route[] };
  redirects: Route[];
}

/**
 * Runs Next's loadCustomRoutes (validation included). Next calls process.exit(1) on invalid routes;
 * that is turned into a thrown error carrying the console.error output.
 */
export async function loadRoutes(config: Record<string, unknown>): Promise<LoadedRoutes> {
  const errors: string[] = [];
  const err = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    errors.push(args.map(String).join(" "));
  });
  const exit = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
    throw new Error(`next rejected the routes (exit ${code}):\n${errors.join("\n")}`);
  }) as never);
  try {
    return await loadCustomRoutes(config);
  } finally {
    err.mockRestore();
    exit.mockRestore();
  }
}

function matcher(route: Route) {
  return getPathMatch(route.source, {
    strict: true,
    removeUnnamedParams: true,
    regexModifier: (regex: string) => modifyRouteRegex(regex),
  });
}

function matchRoute(route: Route, pathname: string, headers: Record<string, string>) {
  const params = matcher(route)(pathname);
  if (!params) return false;
  if (route.has || route.missing) {
    const req = { headers: Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])) };
    const hasParams = matchHas(req, {}, route.has, route.missing);
    if (!hasParams) return false;
    Object.assign(params, hasParams);
  }
  return params;
}

/** Applies beforeFiles rewrites in order, chaining like Next does. Returns the final path + query. */
export function applyBeforeFiles(
  routes: LoadedRoutes,
  pathname: string,
  headers: Record<string, string> = {},
): { pathname: string; query: Record<string, unknown>; rewritten: boolean } {
  let current = pathname;
  let query: Record<string, unknown> = {};
  let rewritten = false;
  for (const route of routes.rewrites.beforeFiles) {
    const params = matchRoute(route, current, headers);
    if (!params) continue;
    const { parsedDestination } = prepareDestination({
      appendParamsToQuery: true,
      destination: route.destination,
      params,
      query,
    });
    current = parsedDestination.pathname;
    query = parsedDestination.query;
    rewritten = true;
  }
  return { pathname: current, query, rewritten };
}

/** Response headers config would add for a path (same interpolation as resolve-routes.js). */
export function applyHeaders(routes: LoadedRoutes, pathname: string, reqHeaders: Record<string, string> = {}): Record<string, string> {
  const out: Record<string, string> = {};
  for (const route of routes.headers) {
    const params = matchRoute(route, pathname, reqHeaders);
    if (!params) continue;
    const hasParams = Object.keys(params).length > 0;
    for (const h of route.headers ?? []) {
      const key = hasParams ? compileNonPath(h.key, params) : h.key;
      out[key] = hasParams ? compileNonPath(h.value, params) : h.value;
    }
  }
  return out;
}
