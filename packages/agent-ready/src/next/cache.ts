/**
 * Small in-process cache for generated markdown and text resources, plus ETag helpers.
 *
 * The CDN cache (s-maxage) does most of the work in production. This cache covers `next start`,
 * self-hosting and CDN misses: a repeat request skips the same-origin page fetch and the conversion.
 * Entries expire after `ttlMs` so content edits and ISR revalidation show up quickly.
 */
import { createHash } from "node:crypto";

interface Entry {
  value: CachedBody;
  expires: number;
}

export interface CachedBody {
  body: string;
  headers: Record<string, string>;
  etag: string;
}

export class TtlCache {
  private map = new Map<string, Entry>();
  constructor(
    private ttlMs: number,
    private max = 500,
  ) {}

  get(key: string, now = Date.now()): CachedBody | undefined {
    const hit = this.map.get(key);
    if (!hit) return undefined;
    if (hit.expires <= now) {
      this.map.delete(key);
      return undefined;
    }
    // Refresh LRU position.
    this.map.delete(key);
    this.map.set(key, hit);
    return hit.value;
  }

  set(key: string, value: CachedBody, now = Date.now()): void {
    if (this.ttlMs <= 0) return;
    this.map.delete(key);
    this.map.set(key, { value, expires: now + this.ttlMs });
    while (this.map.size > this.max) {
      const oldest = this.map.keys().next().value;
      if (oldest === undefined) break;
      this.map.delete(oldest);
    }
  }

  clear(): void {
    this.map.clear();
  }

  get size(): number {
    return this.map.size;
  }
}

/** Weak ETag from the body bytes. */
export function etagFor(body: string): string {
  return `W/"${createHash("sha1").update(body, "utf8").digest("base64url").slice(0, 27)}"`;
}

/** True when If-None-Match lists this ETag (or `*`). Weak comparison, as RFC 9110 requires for GET. */
export function notModified(request: Request, etag: string): boolean {
  const inm = request.headers.get("if-none-match");
  if (!inm) return false;
  const strip = (t: string) => t.trim().replace(/^W\//, "");
  const want = strip(etag);
  return inm.split(",").some((t) => t.trim() === "*" || strip(t) === want);
}

/** Builds the response for a cached or fresh body, answering 304 when the client already has it. */
export function cachedResponse(request: Request, entry: CachedBody, timing: string): Response {
  const headers: Record<string, string> = { ...entry.headers, ETag: entry.etag, "Server-Timing": timing };
  if (notModified(request, entry.etag)) {
    delete headers["Content-Type"];
    return new Response(null, { status: 304, headers });
  }
  return new Response(entry.body, { status: 200, headers });
}

/** One shared cache per server process. TTL comes from the resolved options (cacheTtl seconds). */
let shared: { ttl: number; cache: TtlCache } | null = null;
export function sharedCache(ttlSeconds: number): TtlCache {
  if (!shared || shared.ttl !== ttlSeconds) shared = { ttl: ttlSeconds, cache: new TtlCache(ttlSeconds * 1000) };
  return shared.cache;
}

const inflight = new Map<string, Promise<CachedBody>>();

export function ms(start: number): string {
  return (performance.now() - start).toFixed(1);
}

/**
 * Serves a generated text body from the shared cache, computing it on a miss.
 * `headers` must include Content-Type; Cache-Control is added when missing.
 */
export async function cachedText(
  request: Request,
  key: string,
  ttlSeconds: number,
  compute: () => Promise<{ body: string; headers: Record<string, string> }>,
): Promise<Response> {
  const t0 = performance.now();
  const cache = sharedCache(ttlSeconds);
  const hit = cache.get(key);
  if (hit) return cachedResponse(request, hit, `cache;desc="hit", total;dur=${ms(t0)}`);
  // Concurrent misses share one generation (llms-full.txt fetches every page: don't do that N times at once).
  let pending = inflight.get(key);
  if (!pending) {
    pending = compute()
      .then(({ body, headers }) => {
        const entry: CachedBody = {
          body,
          headers: { "Cache-Control": "public, s-maxage=3600, stale-while-revalidate=86400", ...headers },
          etag: etagFor(body),
        };
        cache.set(key, entry);
        return entry;
      })
      .finally(() => inflight.delete(key));
    inflight.set(key, pending);
  }
  const entry = await pending;
  return cachedResponse(request, entry, `generate;dur=${ms(t0)}`);
}
