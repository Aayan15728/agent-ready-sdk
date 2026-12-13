import { describe, expect, it } from "vitest";
import { CHECK_ORDER, WEIGHTS, computeScore, result } from "../../src/cli/score.js";

describe("scoring", () => {
  it("weights sum to 100", () => {
    expect(Object.values(WEIGHTS).reduce((a, b) => a + b, 0)).toBe(100);
    expect(CHECK_ORDER).toHaveLength(Object.keys(WEIGHTS).length);
  });

  it("all checks passing scores 100", () => {
    const checks = CHECK_ORDER.map((id) => result(id, 1, "ok"));
    expect(computeScore(checks)).toEqual({ score: 100, earned: 100, possible: 100 });
  });

  it("all failing scores 0", () => {
    expect(computeScore(CHECK_ORDER.map((id) => result(id, 0, "no"))).score).toBe(0);
  });

  it("skipped checks are removed from the denominator", () => {
    const checks = CHECK_ORDER.map((id) => (id === "ssr-ratio" ? result(id, "skip", "n/a") : result(id, 1, "ok")));
    expect(computeScore(checks)).toEqual({ score: 100, earned: 90, possible: 90 });

    const half = CHECK_ORDER.map((id) =>
      id === "ssr-ratio" ? result(id, "skip", "n/a") : id === "markdown-accept" ? result(id, 0, "no") : result(id, 1, "ok"),
    );
    // 65 of 90 → 72
    expect(computeScore(half).score).toBe(72);
  });

  it("partial results round points and derive status", () => {
    const r = result("robots", 6 / 7, "blocks GPTBot", { fix: "allow it" });
    expect(r.points).toBe(13);
    expect(r.status).toBe("warn");
    expect(r.fix).toBe("allow it");
    expect(result("robots", 1, "ok", { fix: "unused" }).fix).toBeUndefined();
    expect(result("json-ld", 0, "none").status).toBe("fail");
    expect(result("ssr-ratio", 0, "js only", { status: "warn" }).status).toBe("warn");
  });

  it("no scorable checks gives 0", () => {
    expect(computeScore([result("ssr-ratio", "skip", "n/a")]).score).toBe(0);
  });
});
