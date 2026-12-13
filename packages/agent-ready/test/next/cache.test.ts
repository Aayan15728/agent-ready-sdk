import { describe, expect, it } from "vitest";
import { TtlCache, cachedResponse, cachedText, etagFor, notModified } from "../../src/next/cache.js";

const entry = (body: string) => ({ body, headers: { "Content-Type": "text/markdown" }, etag: etagFor(body) });

describe("TtlCache", () => {
  it("expires entries after the TTL", () => {
    const c = new TtlCache(1000);
    c.set("a", entry("x"), 0);
    expect(c.get("a", 999)?.body).toBe("x");
    expect(c.get("a", 1000)).toBeUndefined();
    expect(c.size).toBe(0);
  });

  it("evicts the least recently used entry past max", () => {
    const c = new TtlCache(10_000, 2);
    c.set("a", entry("a"), 0);
    c.set("b", entry("b"), 0);
    c.get("a", 1); // a is now most recent
    c.set("c", entry("c"), 2);
    expect(c.get("b", 3)).toBeUndefined();
    expect(c.get("a", 3)?.body).toBe("a");
    expect(c.get("c", 3)?.body).toBe("c");
  });

  it("stores nothing with a TTL of 0", () => {
    const c = new TtlCache(0);
    c.set("a", entry("a"));
    expect(c.size).toBe(0);
  });
});

describe("ETags", () => {
  it("are weak, stable and body-dependent", () => {
    expect(etagFor("hello")).toMatch(/^W\/"[\w-]+"$/);
    expect(etagFor("hello")).toBe(etagFor("hello"));
    expect(etagFor("hello")).not.toBe(etagFor("hello!"));
  });

  it("match If-None-Match with weak comparison, lists and *", () => {
    const tag = etagFor("x");
    const req = (inm?: string) => new Request("http://a/", { headers: inm ? { "if-none-match": inm } : {} });
    expect(notModified(req(), tag)).toBe(false);
    expect(notModified(req(tag), tag)).toBe(true);
    expect(notModified(req(tag.replace(/^W\//, "")), tag)).toBe(true);
    expect(notModified(req(`"other", ${tag}`), tag)).toBe(true);
    expect(notModified(req("*"), tag)).toBe(true);
    expect(notModified(req('"other"'), tag)).toBe(false);
  });

  it("cachedResponse answers 304 without a body or Content-Type", async () => {
    const e = entry("# Hi");
    const fresh = cachedResponse(new Request("http://a/"), e, "t;dur=1");
    expect(fresh.status).toBe(200);
    expect(fresh.headers.get("etag")).toBe(e.etag);
    expect(fresh.headers.get("server-timing")).toBe("t;dur=1");
    expect(await fresh.text()).toBe("# Hi");

    const cached = cachedResponse(new Request("http://a/", { headers: { "if-none-match": e.etag } }), e, "t");
    expect(cached.status).toBe(304);
    expect(cached.headers.get("content-type")).toBeNull();
    expect(await cached.text()).toBe("");
  });
});

describe("cachedText", () => {
  it("computes once, then serves hits; concurrent misses share one computation", async () => {
    let calls = 0;
    const compute = async () => {
      calls++;
      await new Promise((r) => setTimeout(r, 20));
      return { body: "llms", headers: { "Content-Type": "text/plain" } };
    };
    const key = `test-${Math.random()}`;
    const req = () => new Request("http://a/llms.txt");
    const [a, b, c] = await Promise.all([cachedText(req(), key, 60, compute), cachedText(req(), key, 60, compute), cachedText(req(), key, 60, compute)]);
    expect(calls).toBe(1);
    expect(await a.text()).toBe("llms");
    expect(await b.text()).toBe("llms");
    expect(c.headers.get("cache-control")).toContain("s-maxage");

    const hit = await cachedText(req(), key, 60, compute);
    expect(calls).toBe(1);
    expect(hit.headers.get("server-timing")).toContain('desc="hit"');
  });

  it("does not cache a failed computation", async () => {
    const key = `fail-${Math.random()}`;
    await expect(cachedText(new Request("http://a/"), key, 60, () => Promise.reject(new Error("boom")))).rejects.toThrow("boom");
    const ok = await cachedText(new Request("http://a/"), key, 60, async () => ({ body: "ok", headers: { "Content-Type": "text/plain" } }));
    expect(await ok.text()).toBe("ok");
  });
});
